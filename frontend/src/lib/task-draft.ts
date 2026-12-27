/**
 * A task while it is being written in the task sheet, and what is sent when it is saved. Only
 * what changed goes to the server: a new rule starts the series again, so an unchanged rule is
 * never sent along with a new title.
 */
import { weekdayIndex } from './dates';
import { DEFAULT_RULE, upcoming, type Base, type Freq, type Rule } from './recurrence';
import { currentTurn } from './tasks';
import type { AssignMode, Task } from './types';

export interface Draft {
  title: string;
  note: string;
  listId: number;
  freq: Freq;
  interval: number;
  base: Base;
  /** Bit 0 = Monday; weekly tasks always name their days */
  weekdays: number;
  monthMode: 'day' | 'nth';
  /** 1–31, or -1 for the last day */
  monthDay: number;
  /** 1–4, or -1 for the last */
  nth: number;
  nthWeekday: number;
  month: number;
  /** The day a recurring series counts from */
  anchor: string;
  /** Set by hand; otherwise an unchanged rule keeps its series */
  anchorTouched: boolean;
  /** A one-off task: its date, '' for some day */
  dueOn: string;
  assignMode: AssignMode;
  assigneeId: number | null;
  rotation: number[];
  /** Whose turn it is next, when set by hand */
  nextUserId: number | null;
}

const day = (iso: string) => Number(iso.slice(8, 10));
const monthOf = (iso: string) => Number(iso.slice(5, 7));

export function freshDraft(today: string, listId: number): Draft {
  return {
    title: '',
    note: '',
    listId,
    freq: 'once',
    interval: 1,
    base: 'fixed',
    weekdays: 1 << weekdayIndex(today),
    monthMode: 'day',
    monthDay: day(today),
    nth: 1,
    nthWeekday: weekdayIndex(today),
    month: monthOf(today),
    anchor: today,
    anchorTouched: false,
    dueOn: '',
    assignMode: 'open',
    assigneeId: null,
    rotation: [],
    nextUserId: null,
  };
}

export function draftOf(task: Task, today: string): Draft {
  const rule = task.rule;
  const anchor = task.anchor_on;
  return {
    title: task.title,
    note: task.note ?? '',
    listId: task.list_id,
    freq: rule.freq,
    interval: rule.interval,
    base: rule.base,
    weekdays: rule.weekdays || 1 << weekdayIndex(anchor),
    monthMode: rule.nth !== null ? 'nth' : 'day',
    monthDay: rule.month_day ?? day(anchor),
    nth: rule.nth ?? 1,
    nthWeekday: rule.nth_weekday ?? weekdayIndex(anchor),
    month: rule.month ?? monthOf(anchor),
    // A changed rule starts again from here: not from a day long past
    anchor: anchor < today ? today : anchor,
    anchorTouched: false,
    dueOn: task.rule.freq === 'once' ? (task.due_on ?? '') : '',
    assignMode: task.assign_mode,
    assigneeId: task.assign_mode === 'person' ? task.assignee_id : null,
    rotation: task.rotation,
    nextUserId: null,
  };
}

/** A new task that starts as a copy of another: the same rule and people, and a date that is not past. */
export function copyDraft(task: Task, today: string, listId: number): Draft {
  const draft = draftOf(task, today);
  return { ...draft, listId, dueOn: draft.dueOn && draft.dueOn < today ? today : draft.dueOn };
}

export function ruleOf(draft: Draft): Rule {
  if (draft.freq === 'once') return DEFAULT_RULE;
  const rule: Rule = { ...DEFAULT_RULE, freq: draft.freq, interval: draft.interval, base: draft.base };
  // Counted from the day it was done: only the interval counts
  if (draft.base === 'floating' || draft.freq === 'day') return rule;
  if (draft.freq === 'week') return { ...rule, weekdays: draft.weekdays };
  const on = draft.monthMode === 'nth' ? { nth: draft.nth, nth_weekday: draft.nthWeekday } : { month_day: draft.monthDay };
  return { ...rule, ...on, month: draft.freq === 'year' ? draft.month : null };
}

const sameRule = (a: Rule, b: Rule) => (Object.keys(a) as (keyof Rule)[]).every((key) => a[key] === b[key]);

/** A stored rule with what it takes from its anchor filled in, as the sheet would write it. */
function completed(rule: Rule, anchor: string): Rule {
  if (rule.freq === 'once' || rule.base === 'floating' || rule.freq === 'day') return rule;
  if (rule.freq === 'week') return { ...rule, weekdays: rule.weekdays || 1 << weekdayIndex(anchor) };
  const on = rule.nth !== null ? {} : { month_day: rule.month_day ?? day(anchor) };
  return { ...rule, ...on, month: rule.freq === 'year' ? (rule.month ?? monthOf(anchor)) : null };
}
const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((value, i) => value === b[i]);

/** Whether saving starts the series again (a new rule, or a new start day). */
export function restarts(draft: Draft, task: Task | null): boolean {
  if (!task) return true;
  const rule = ruleOf(draft);
  if (!sameRule(rule, completed(task.rule, task.anchor_on))) return true;
  return rule.freq !== 'once' && draft.anchorTouched;
}

/** The next dates the rule gives, for the preview; empty when the rule cannot be. */
export function nextDates(draft: Draft, task: Task | null, count = 3): string[] {
  const rule = ruleOf(draft);
  if (rule.freq === 'once') return [];
  try {
    if (task && !restarts(draft, task)) return upcoming(rule, task.anchor_on, task.series_due ?? draft.anchor, count);
    return upcoming(rule, draft.anchor, draft.anchor, count);
  } catch {
    return [];
  }
}

/** Whose turn it is in the draft: set by hand, or as the task has it (while still in the order). */
export function nextInTurn(draft: Draft, task: Task | null, active: ReadonlySet<number>): number | null {
  if (draft.nextUserId !== null && draft.rotation.includes(draft.nextUserId)) return draft.nextUserId;
  const now = task && task.assign_mode === 'rotation' ? currentTurn(task, active)?.userId : undefined;
  if (now !== undefined && draft.rotation.includes(now)) return now;
  return draft.rotation.find((id) => active.has(id)) ?? null;
}

/** What is missing before the draft can be saved: a code of errors in de.ts, or null. */
export function missing(draft: Draft): string | null {
  if (draft.assignMode === 'person' && draft.assigneeId === null) return 'assignee_required';
  if (draft.assignMode === 'rotation' && draft.rotation.length === 0) return 'rotation_empty';
  return null;
}

function assignment(draft: Draft) {
  if (draft.assignMode === 'person') return { assign_mode: 'person' as const, assignee_id: draft.assigneeId };
  if (draft.assignMode === 'rotation') {
    return { assign_mode: 'rotation' as const, rotation: draft.rotation, ...(draft.nextUserId !== null ? { next_user_id: draft.nextUserId } : {}) };
  }
  return { assign_mode: 'open' as const };
}

/** The body of POST /tasks. */
export function createBody(draft: Draft) {
  const rule = ruleOf(draft);
  return {
    list_id: draft.listId,
    title: draft.title.trim(),
    note: draft.note.trim() || null,
    rule,
    ...(rule.freq === 'once' ? { due_on: draft.dueOn || null } : { anchor_on: draft.anchor }),
    ...assignment(draft),
  };
}

/** The body of PATCH /tasks/{id}: the version and what changed. */
export function updateBody(draft: Draft, task: Task): Record<string, unknown> {
  const body: Record<string, unknown> = { version: task.version };
  const rule = ruleOf(draft);
  if (draft.title.trim() !== task.title) body.title = draft.title.trim();
  if ((draft.note.trim() || null) !== task.note) body.note = draft.note.trim() || null;
  if (draft.listId !== task.list_id) body.list_id = draft.listId;
  if (restarts(draft, task)) {
    body.rule = rule;
    if (rule.freq !== 'once') body.anchor_on = draft.anchor;
  }
  if (rule.freq === 'once') {
    const due = draft.dueOn || null;
    if (body.rule || due !== task.due_on) {
      if (due) body.due_on = due;
      else body.clear_due_on = true;
    }
  }
  const before = task.assign_mode === 'person' ? task.assignee_id : null;
  const changed =
    draft.assignMode !== task.assign_mode ||
    (draft.assignMode === 'person' && draft.assigneeId !== before) ||
    (draft.assignMode === 'rotation' && (!sameList(draft.rotation, task.rotation) || draft.nextUserId !== null));
  if (changed) Object.assign(body, assignment(draft));
  return body;
}
