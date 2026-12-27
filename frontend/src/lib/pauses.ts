/**
 * Days on which a task rests (its own pause, people or the household away): the twin of
 * backend/app/services/pauses.py, which explains the rules. The web app needs them to show the
 * next date at once after ticking off without a connection, and for the week. Both are checked
 * against backend/tests/fixtures/pause_cases.json (pauses.test.ts).
 */
import { addDays } from './dates';
import { dueStatus, firstSlotOnOrAfter, nextSlotAfter, type DueStatus, type RecurrenceState, type Rule } from './recurrence';

export type RestWhy = 'task' | 'household' | 'away';

/** Days someone is away, both ends included; user_id null: the whole household. */
export interface Away {
  user_id: number | null;
  from_on: string;
  to_on: string;
}

/** A task rests: the first day it goes on, and why it rested on the day asked about. */
export interface Rest {
  back_on: string;
  why: RestWhy;
}

/** What can make one task rest: its own pause and the people it waits for. */
export interface Waits {
  resume_on: string | null;
  people: readonly number[];
}

const MAX_ROUNDS = 400;

export class Absences {
  private readonly spans = new Map<number | null, [string, string][]>();

  constructor(aways: readonly Away[] = []) {
    for (const away of aways) {
      const spans = this.spans.get(away.user_id) ?? [];
      spans.push([away.from_on, away.to_on]);
      this.spans.set(away.user_id, spans);
    }
  }

  /** The last day of the absence of this person (null: of the household) that holds on the day. */
  lastDay(userId: number | null, day: string): string | null {
    let last: string | null = null;
    for (const [from, to] of this.spans.get(userId) ?? []) {
      if (from <= day && day <= to && (last === null || to > last)) last = to;
    }
    return last;
  }

  isAway(userId: number, day: string): boolean {
    return this.lastDay(userId, day) !== null || this.lastDay(null, day) !== null;
  }

  private reason(waits: Waits, day: string): [string, RestWhy] | null {
    if (waits.resume_on !== null && day < waits.resume_on) return [addDays(waits.resume_on, -1), 'task'];
    const household = this.lastDay(null, day);
    if (household !== null) return [household, 'household'];
    if (waits.people.length > 0) {
      const ends = waits.people.map((userId) => this.lastDay(userId, day));
      // The first one back ends it
      if (ends.every((end) => end !== null)) return [(ends as string[]).reduce((a, b) => (a < b ? a : b)), 'away'];
    }
    return null;
  }

  /** Whether the task rests on the day; rests that follow each other count as one. */
  rest(waits: Waits, day: string): Rest | null {
    let first: RestWhy | null = null;
    let back = day;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const found = this.reason(waits, back);
      if (found === null) break;
      first ??= found[1];
      back = addDays(found[0], 1);
    }
    return first ? { back_on: back, why: first } : null;
  }

  /** The day if the task does not rest then, else its first date after the rest. */
  shift(waits: Waits, rule: Rule, anchor: string, day: string, seenOn: string | null = null): string {
    const fixed = rule.freq !== 'once' && rule.base === 'fixed';
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const rest = this.rest(waits, day);
      if (rest === null || (seenOn !== null && rest.back_on > seenOn)) break;
      day = fixed ? firstSlotOnOrAfter(rule, anchor, rest.back_on) : rest.back_on;
    }
    return day;
  }

  /** The task as it stands with its rests: both dates moved past them. */
  shown(waits: Waits, rule: Rule, anchor: string, state: RecurrenceState, seenOn: string | null = null): RecurrenceState {
    if (state.closed) return state;
    const series = state.series_due && this.shift(waits, rule, anchor, state.series_due, seenOn);
    if (state.due_on === state.series_due) return { ...state, series_due: series, due_on: series };
    return { ...state, series_due: series, due_on: state.due_on && this.shift(waits, rule, anchor, state.due_on, seenOn) };
  }

  /** The task as a tick on day ``on`` finds it: only rests that are over by then moved its dates. */
  counted(waits: Waits, rule: Rule, anchor: string, state: RecurrenceState, on: string): RecurrenceState {
    return this.shown(waits, rule, anchor, state, on);
  }

  /** Where a task stands today: "paused" while it rests today and the rest holds it back. */
  status(waits: Waits, stored: RecurrenceState, shown: RecurrenceState, today: string): [DueStatus, number, Rest | null] {
    const [status, overdue] = dueStatus(shown, today);
    if (status === 'closed' || status === 'someday') return [status, overdue, null];
    const rest = this.rest(waits, today);
    if (rest !== null && stored.due_on !== null && stored.due_on < rest.back_on) return ['paused', 0, rest];
    return [status, overdue, null];
  }

  /** Further dates of a fixed series that passed, without those on days of rest. */
  missed(waits: Waits, rule: Rule, anchor: string, shown: RecurrenceState, today: string): number {
    if (rule.freq === 'once' || rule.base === 'floating' || shown.closed || shown.series_due === null) return 0;
    let count = 0;
    let day = shown.series_due;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      day = nextSlotAfter(rule, anchor, day);
      if (day > today || count >= 99) break;
      if (this.rest(waits, day) === null) count += 1;
    }
    return count;
  }

  /**
   * Whose turn it is on the day: from ``pos`` on, the first one still in the household and
   * not away that day ([position in the order, person]). If all are away, the first one still
   * in the household.
   */
  turn(order: readonly number[], pos: number, active: ReadonlySet<number>, day: string): [number, number] | null {
    const members: [number, number][] = [];
    for (let step = 0; step < order.length; step++) {
      const index = (pos + step) % order.length;
      if (active.has(order[index])) members.push([index, order[index]]);
    }
    return members.find(([, userId]) => !this.isAway(userId, day)) ?? members[0] ?? null;
  }
}

/** The day that decides whose turn it is: the day the task is due, today once it is late. */
export function turnDay(shown: Pick<RecurrenceState, 'due_on'>, today: string): string {
  return shown.due_on && shown.due_on > today ? shown.due_on : today;
}
