/**
 * The rules of recurring tasks: the twin of backend/app/services/recurrence.py, which explains
 * them. The web app needs them to show the next date at once after ticking off without a
 * connection, and for the preview in the task sheet. Both are checked against
 * backend/tests/fixtures/recurrence_cases.json (recurrence.test.ts).
 */
import { addDays, addMonths, daysBetween, lastDay, makeDay, weekdayIndex, weekStart } from './dates';

export type Freq = 'once' | 'day' | 'week' | 'month' | 'year';
export type Base = 'fixed' | 'floating';
/** "paused" comes from lib/pauses.ts: dueStatus() itself never says it */
export type DueStatus = 'overdue' | 'today' | 'soon' | 'later' | 'paused' | 'someday' | 'closed';

export const LAST = -1;
export const SOON_DAYS = 6;
const MAX_ROUNDS = 64;

export interface Rule {
  freq: Freq;
  interval: number;
  /** Bit 0 = Monday … bit 6 = Sunday; 0 = the anchor's weekday */
  weekdays: number;
  month_day: number | null;
  nth: number | null;
  nth_weekday: number | null;
  month: number | null;
  base: Base;
}

export interface RecurrenceState {
  series_due: string | null;
  due_on: string | null;
  last_done_on: string | null;
  rotation_pos: number;
  closed: boolean;
}

export interface Action {
  kind: 'done' | 'skip' | 'postpone';
  on: string;
  rotate?: boolean;
}

export class RuleError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export const DEFAULT_RULE: Rule = {
  freq: 'once',
  interval: 1,
  weekdays: 0,
  month_day: null,
  nth: null,
  nth_weekday: null,
  month: null,
  base: 'fixed',
};

const parts = (iso: string) => iso.split('-').map(Number) as [number, number, number];
const monthNumber = (iso: string) => {
  const [y, m] = parts(iso);
  return y * 12 + m - 1;
};
const fromMonthNumber = (n: number): [number, number] => [Math.floor(n / 12), (n % 12) + 1];
const roundUp = (value: number, step: number) => Math.ceil(Math.max(value, 0) / step) * step;
const weekdaysOf = (rule: Rule, anchor: string) => rule.weekdays || 1 << weekdayIndex(anchor);

/** The rule's day in one month (month and year rules). */
export function dayOfMonth(rule: Rule, anchor: string, year: number, month: number): string {
  const last = lastDay(year, month);
  if (rule.nth !== null && rule.nth_weekday !== null) {
    if (rule.nth === LAST) {
      const end = makeDay(year, month, last);
      return addDays(end, -((weekdayIndex(end) - rule.nth_weekday + 7) % 7));
    }
    const first = makeDay(year, month, 1);
    return addDays(first, ((rule.nth_weekday - weekdayIndex(first) + 7) % 7) + 7 * (rule.nth - 1));
  }
  const wanted = rule.month_day ?? parts(anchor)[2];
  return makeDay(year, month, wanted === LAST ? last : Math.min(wanted, last));
}

/** The first date of a fixed rule strictly after `day`. */
export function nextSlotAfter(rule: Rule, anchor: string, day: string): string {
  const n = rule.interval;
  if (rule.freq === 'once') throw new RuleError('rule_once');
  if (rule.freq === 'day') {
    if (day < anchor) return anchor;
    return addDays(anchor, (Math.floor(daysBetween(anchor, day) / n) + 1) * n);
  }
  if (rule.freq === 'week') {
    const mask = weekdaysOf(rule, anchor);
    const start = weekStart(anchor);
    let week = roundUp(Math.floor(daysBetween(start, weekStart(day)) / 7), n);
    for (let round = 0; round < MAX_ROUNDS; round++, week += n) {
      const monday = addDays(start, 7 * week);
      for (let weekday = 0; weekday < 7; weekday++) {
        const candidate = addDays(monday, weekday);
        if ((mask >> weekday) & 1 && candidate > day && candidate >= anchor) return candidate;
      }
    }
    throw new Error('no date found');
  }
  if (rule.freq === 'month') {
    const base = monthNumber(anchor);
    let months = roundUp(monthNumber(day) - base, n);
    for (let round = 0; round < MAX_ROUNDS; round++, months += n) {
      const candidate = dayOfMonth(rule, anchor, ...fromMonthNumber(base + months));
      if (candidate > day && candidate >= anchor) return candidate;
    }
    throw new Error('no date found');
  }
  const [anchorYear, anchorMonth] = parts(anchor);
  const month = rule.month ?? anchorMonth;
  let years = roundUp(parts(day)[0] - anchorYear, n);
  for (let round = 0; round < MAX_ROUNDS; round++, years += n) {
    const candidate = dayOfMonth(rule, anchor, anchorYear + years, month);
    if (candidate > day && candidate >= anchor) return candidate;
  }
  throw new Error('no date found');
}

export function firstSlotOnOrAfter(rule: Rule, anchor: string, day: string): string {
  return nextSlotAfter(rule, anchor, addDays(day, -1));
}

/** A floating rule: the next date counted from the day it was done. */
export function addInterval(rule: Rule, day: string): string {
  const n = rule.interval;
  switch (rule.freq) {
    case 'day':
      return addDays(day, n);
    case 'week':
      return addDays(day, 7 * n);
    case 'month':
      return addMonths(day, n);
    case 'year':
      return addMonths(day, 12 * n);
    default:
      throw new RuleError('rule_once');
  }
}

export function firstDue(rule: Rule, anchor: string): string {
  if (rule.freq === 'once' || rule.base === 'floating') return anchor;
  return firstSlotOnOrAfter(rule, anchor, anchor);
}

/** The next `count` dates from `start` on, for the preview in the task sheet. */
export function upcoming(rule: Rule, anchor: string, start: string, count: number): string[] {
  if (rule.freq === 'once') return [start];
  const found: string[] = [];
  let day = rule.base === 'floating' ? start : firstSlotOnOrAfter(rule, anchor, start);
  while (found.length < count) {
    found.push(day);
    day = rule.base === 'floating' ? addInterval(rule, day) : nextSlotAfter(rule, anchor, day);
  }
  return found;
}

/** The task after it was done, skipped or postponed. */
export function advance(state: RecurrenceState, rule: Rule, anchor: string, action: Action): RecurrenceState {
  if (action.kind === 'postpone') return { ...state, due_on: action.on };
  const rotate = action.kind === 'done' && action.rotate ? 1 : 0;
  if (rule.freq === 'once') {
    if (action.kind === 'skip') throw new RuleError('skip_once');
    return { ...state, closed: true, last_done_on: action.on, rotation_pos: state.rotation_pos + rotate };
  }
  let following: string;
  if (rule.base === 'floating') {
    following = addInterval(rule, action.on);
  } else {
    const reference = state.series_due && state.series_due > action.on ? state.series_due : action.on;
    following = nextSlotAfter(rule, anchor, reference);
  }
  return {
    series_due: following,
    due_on: following,
    last_done_on: action.kind === 'done' ? action.on : state.last_done_on,
    rotation_pos: state.rotation_pos + rotate,
    closed: false,
  };
}

/** Where a task stands today, and by how many days it is overdue (0 otherwise). */
export function dueStatus(state: Pick<RecurrenceState, 'due_on' | 'closed'>, today: string): [DueStatus, number] {
  if (state.closed) return ['closed', 0];
  if (state.due_on === null) return ['someday', 0];
  if (state.due_on < today) return ['overdue', daysBetween(state.due_on, today)];
  if (state.due_on === today) return ['today', 0];
  if (state.due_on <= addDays(today, SOON_DAYS)) return ['soon', 0];
  return ['later', 0];
}

/** How many more dates of a fixed series passed since the one that is due (at most 99). */
export function missedCount(rule: Rule, anchor: string, state: RecurrenceState, today: string): number {
  if (rule.freq === 'once' || rule.base === 'floating' || state.closed || state.series_due === null) return 0;
  let count = 0;
  let day = state.series_due;
  while (count < 99) {
    day = nextSlotAfter(rule, anchor, day);
    if (day > today) break;
    count++;
  }
  return count;
}
