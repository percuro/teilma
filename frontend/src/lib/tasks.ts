/**
 * Tasks as the person sees them: whose turn it is, where a task stands today, and what ticking
 * it off does, at once and without a connection. The server decides the same way
 * (backend/app/services/task_service.py, completion_service.py); its answer replaces this.
 */
import { Absences, turnDay, type Away, type Waits } from './pauses';
import { advance, type RecurrenceState } from './recurrence';
import type { Board, Task } from './types';

export interface Turn {
  index: number;
  userId: number;
}

/** A household on one day: who is in it and who is away when. */
export interface Presence {
  today: string;
  active: ReadonlySet<number>;
  absences: Absences;
}

export function presenceOf(today: string, active: ReadonlySet<number>, aways: readonly Away[] = []): Presence {
  return { today, active, absences: new Absences(aways) };
}

/** The dates as shown. */
export function stateOf(task: Task): RecurrenceState {
  return {
    series_due: task.series_due,
    due_on: task.due_on,
    last_done_on: task.last_done_on,
    rotation_pos: task.rotation_pos,
    closed: task.closed,
  };
}

/** The dates as kept: what ticking off works from. */
export function storedState(task: Task): RecurrenceState {
  return { ...stateOf(task), series_due: task.stored_series_due, due_on: task.stored_due_on };
}

/**
 * A board kept on the device by a version before pauses: the dates shown were the dates kept,
 * nothing was paused and nobody away.
 */
export function upgradeBoard(board: Board): Board {
  if (board.absences && board.tasks.every((task) => task.stored_due_on !== undefined)) return board;
  return {
    ...board,
    absences: board.absences ?? [],
    tasks: board.tasks.map((task) =>
      task.stored_due_on !== undefined
        ? task
        : { ...task, stored_series_due: task.series_due, stored_due_on: task.due_on, resume_on: null, rest: null },
    ),
  };
}

/** Whose turn it is by the order alone: from rotation_pos on, the first member still in the household. */
export function currentTurn(task: Pick<Task, 'assign_mode' | 'rotation' | 'rotation_pos'>, active: ReadonlySet<number>): Turn | null {
  const order = task.rotation;
  if (task.assign_mode !== 'rotation' || order.length === 0) return null;
  for (let step = 0; step < order.length; step++) {
    const index = (task.rotation_pos + step) % order.length;
    if (active.has(order[index])) return { index, userId: order[index] };
  }
  return null;
}

/** What can make the task rest: its own pause and the people it waits for. */
export function waitsOf(task: Task, active: ReadonlySet<number>): Waits {
  let people: number[] = [];
  if (task.assign_mode === 'person') people = task.assignee_id !== null && active.has(task.assignee_id) ? [task.assignee_id] : [];
  else if (task.assign_mode === 'rotation') people = task.rotation.filter((userId) => active.has(userId));
  return { resume_on: task.resume_on, people };
}

/** Whose turn it is: whoever is away on the day the task is due is passed over. */
export function turnNow(task: Task, here: Presence): Turn | null {
  if (task.assign_mode !== 'rotation') return null;
  const found = here.absences.turn(task.rotation, task.rotation_pos, here.active, turnDay(task, here.today));
  return found ? { index: found[0], userId: found[1] } : null;
}

/** Who the task is for now: the person (while a member), whose turn it is, or nobody in particular. */
export function assigneeNow(task: Task, here: Presence): number | null {
  if (task.assign_mode === 'person') return task.assignee_id !== null && here.active.has(task.assignee_id) ? task.assignee_id : null;
  return turnNow(task, here)?.userId ?? null;
}

/**
 * The task as it stands in this household today, worked out from the dates as kept: the
 * server's answer may be from before midnight, or from before a tick made on this device.
 */
export function onDay(task: Task, here: Presence): Task {
  const waits = waitsOf(task, here.active);
  const stored = storedState(task);
  const shown = here.absences.shown(waits, task.rule, task.anchor_on, stored);
  const [status, overdue, rest] = here.absences.status(waits, stored, shown, here.today);
  const missed = here.absences.missed(waits, task.rule, task.anchor_on, shown, here.today);
  const next: Task = { ...task, series_due: shown.series_due, due_on: shown.due_on, status, overdue_days: overdue, missed, rest };
  next.assignee_id = assigneeNow(next, here);
  const same =
    next.series_due === task.series_due &&
    next.due_on === task.due_on &&
    status === task.status &&
    overdue === task.overdue_days &&
    missed === task.missed &&
    next.assignee_id === task.assignee_id &&
    (rest?.back_on ?? null) === (task.rest?.back_on ?? null) &&
    (rest?.why ?? null) === (task.rest?.why ?? null);
  return same ? task : next;
}

export interface Tick {
  kind: 'done' | 'skip';
  /** The household's day it was done on */
  on: string;
  /** Whom it counts for; null: the person it is for, or whoever taps */
  doneBy: number | null;
}

/** Whom a tick counts for when nobody says otherwise. */
export function creditFor(task: Task, here: Presence, me: number): number {
  return assigneeNow(task, here) ?? me;
}

/** The task after a tick, the way the server will see it. */
export function tickLocally(task: Task, tick: Tick, here: Presence, me: number): Task {
  // Rests that are over on the day of the tick have moved the date it counts for
  let state = here.absences.counted(waitsOf(task, here.active), task.rule, task.anchor_on, storedState(task), tick.on);
  let rotate = false;
  if (tick.kind === 'done') {
    const turn = turnNow(task, here);
    // The turn passes on only when the person whose turn it was gets the credit
    rotate = turn !== null && (tick.doneBy ?? creditFor(task, here, me)) === turn.userId;
    if (rotate && turn) state = { ...state, rotation_pos: turn.index };
  }
  const after = advance(state, task.rule, task.anchor_on, { kind: tick.kind, on: tick.on, rotate });
  return onDay(
    {
      ...task,
      stored_series_due: after.series_due,
      stored_due_on: after.due_on,
      series_due: after.series_due,
      due_on: after.due_on,
      last_done_on: after.last_done_on,
      rotation_pos: after.rotation_pos,
      closed: after.closed,
      version: task.version + 1,
    },
    here,
  );
}

const RANK: Record<Task['status'], number> = { overdue: 0, today: 1, soon: 2, later: 3, paused: 4, someday: 5, closed: 6 };

/** Overdue first, then by date; some day and done at the end. */
export function byDue(a: Task, b: Task): number {
  return RANK[a.status] - RANK[b.status] || (a.due_on ?? '').localeCompare(b.due_on ?? '') || a.title.localeCompare(b.title);
}

export type Filter = 'mine' | 'all' | 'open';

export function shown(task: Task, filter: Filter, me: number): boolean {
  if (filter === 'mine') return task.assignee_id === me;
  if (filter === 'open') return task.assignee_id === null;
  return true;
}

/** What a list still holds: due now or soon, and one-off tasks for some day. */
export const isOpen = (task: Task) => task.status !== 'closed' && task.status !== 'later' && task.status !== 'paused';

/** The parts of a list, in the order they are shown. */
export const LIST_SECTIONS = ['due', 'later', 'paused', 'someday', 'closed'] as const;
export type ListSection = (typeof LIST_SECTIONS)[number];

/** Where a task stands in its list: due now or within days, later, for some day, or done. */
export function listSection(task: Task): ListSection {
  if (task.status === 'closed' || task.status === 'later' || task.status === 'someday' || task.status === 'paused') return task.status;
  return 'due';
}

/** Lower case without accents, so "gieß" finds "Gießen" and "mull" finds "Müll". */
const plain = (text: string) =>
  text
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss');

/** Whether every word of the search is in the title or the note of the task. */
export function matches(task: Pick<Task, 'title' | 'note'>, query: string): boolean {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  const text = plain(`${task.title} ${task.note ?? ''}`);
  return words.every((word) => text.includes(word));
}

/** Two letters for the circle next to a name: "Lena" → "LE", "Anna Berg" → "AB". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length > 1 ? [...words[0]][0] + [...words[1]][0] : [...words[0]].slice(0, 2).join('');
  return letters.toLocaleUpperCase();
}
