/**
 * Ticking a task off or skipping it goes through this queue: it is kept on the device, shown at
 * once, and sent in the order it was done as soon as the server can be reached. In a cellar
 * without a signal the list keeps working.
 *
 * Every action carries the version of the task it was made on, and a random id sent as
 * Idempotency-Key: if the request arrived but its answer got lost, sending it again returns the
 * saved entry instead of a second one. If someone else acted on the task in between, the
 * server refuses with the latest entry of the log. When that entry is for the same date, the
 * task was done already: the tick is dropped and the person told. Any other refusal stays here
 * with its error, to be taken over on purpose or discarded. Nothing is counted twice, and
 * nothing is dropped silently.
 */
import { ApiError, apiFetch, apiRequest } from './api';
import { isErrorDetail } from './errors';
import { createOutbox, queuedError, sendTimeout, type Queued, type SyncResult as OutboxResult } from './outbox';
import { tickLocally, type Presence } from './tasks';
import type { Board, Completion, Task, TaskResult } from './types';

export interface TickAction {
  kind: 'done' | 'skip';
  taskId: number;
  /** The version of the task the tick was made on */
  version: number;
  /** The date that was due; null for a task without a date */
  occurrence: string | null;
  /** The household's day it was done on */
  on: string;
  /** Whom it counts for, when someone said so; otherwise the server decides */
  doneBy: number | null;
}

export type QueuedTick = Queued<TickAction>;

export const QUEUE_KEY = 'app:task-queue';

const outbox = createOutbox<TickAction>(QUEUE_KEY);

/** Ticks that reached the server: the entry they wrote, for undo. */
const written = new Map<string, number>();
/** Ticks taken back while they were on their way: undone as soon as their answer arrives. */
const takenBack = new Set<string>();

/** For useSyncExternalStore: the same array until something changes. */
export const allTicks = (): QueuedTick[] => outbox.all();
export const subscribeTicks = (listener: () => void) => outbox.subscribe(listener);

export const queueTick = (userId: number, groupId: number, action: TickAction): QueuedTick =>
  outbox.add(userId, groupId, action);

export const removeTick = (id: string) => outbox.remove(id);

/** Logged out: nothing of this person stays on the device. */
export function clearTicks(): void {
  outbox.clear();
  written.clear();
  takenBack.clear();
}

/** Take a refused tick over anyway, on the task as it is now. */
export function retryTick(id: string, task: Task): void {
  outbox.retry(id, (action) => ({ ...action, version: task.version, occurrence: task.due_on }));
}

/** Count a tick that still waits for someone else. */
export function creditTick(id: string, doneBy: number): void {
  outbox.retry(id, (action) => ({ ...action, doneBy }));
}

export type TakeBack = { waiting: true } | { completionId: number } | { unknown: true };

/**
 * Take a tick back. A tick still waiting leaves the queue; one that reached the server is
 * undone there by the entry it wrote. One on its way is undone when its answer arrives.
 */
export function takeBack(id: string): TakeBack {
  const completionId = written.get(id);
  if (completionId !== undefined) {
    written.delete(id);
    return { completionId };
  }
  if (outbox.all().some((q) => q.id === id)) {
    takenBack.add(id);
    outbox.remove(id);
    return { waiting: true };
  }
  return { unknown: true };
}

export async function undoCompletion(groupId: number, completionId: number): Promise<TaskResult> {
  return apiFetch<TaskResult>(`/v1/groups/${groupId}/completions/${completionId}/undo`, { method: 'POST' });
}

/** The board as the person sees it: what the server last said, with the waiting ticks applied. */
export function applyTicks(board: Board, waiting: QueuedTick[], here: Presence, me: number): Board {
  let tasks = board.tasks;
  let changed = false;
  for (const queued of waiting) {
    if (queued.error) continue;
    const action = queued.action;
    tasks = tasks.map((task) => {
      // Only on the version it was made on: a newer one already holds it (the answer is on its
      // way) or holds someone else's change (the server will refuse the tick)
      if (task.id !== action.taskId || task.closed || task.version !== action.version) return task;
      try {
        changed = true;
        return tickLocally(task, { kind: action.kind, on: action.on, doneBy: action.doneBy }, here, me);
      } catch {
        // A one-off task cannot be skipped: the server will say so
        return task;
      }
    });
  }
  return changed ? { ...board, tasks } : board;
}

/** What the server made of a tick. */
export type Outcome =
  | { result: TaskResult }
  /** Someone else did it already (the latest entry is for the same date) */
  | { already: Completion }
  /** The task was deleted meanwhile */
  | { gone: number };

function lastCompletion(error: ApiError): Completion | null {
  if (!isErrorDetail(error.detail)) return null;
  const last = error.detail.params?.last_completion;
  return last && typeof last === 'object' ? (last as Completion) : null;
}

async function send(queued: QueuedTick): Promise<Outcome> {
  const action = queued.action;
  const body =
    action.kind === 'done'
      ? { version: action.version, occurrence: action.occurrence, done_on: action.on, done_by: action.doneBy }
      : { version: action.version, occurrence: action.occurrence };
  try {
    const { data } = await apiRequest<TaskResult>(`/v1/groups/${queued.groupId}/tasks/${action.taskId}/${action.kind}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Idempotency-Key': queued.id },
      signal: sendTimeout(),
    });
    return { result: data };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.code === 'task_not_found') return { gone: action.taskId };
    if (error instanceof ApiError && error.status === 409 && error.code === 'changed_elsewhere') {
      const last = lastCompletion(error);
      // Same date: done (or skipped) on another device already; counting it again would be wrong
      if (last && last.occurrence === action.occurrence) return { already: last };
    }
    throw error;
  }
}

/** The board after the server answered a tick. */
export function applyOutcome(board: Board, outcome: Outcome): Board {
  if ('result' in outcome) return withResult(board, outcome.result);
  if ('gone' in outcome) return { ...board, tasks: board.tasks.filter((task) => task.id !== outcome.gone) };
  return board;
}

/** The board with a task as the server sent it, and the entry it wrote (if any) on top of the log. */
export function withResult(board: Board, result: TaskResult, removed?: number): Board {
  const known = board.tasks.some((task) => task.id === result.task.id);
  const tasks = known
    ? board.tasks.map((task) => (task.id === result.task.id ? result.task : task))
    : [...board.tasks, result.task];
  let recent = removed === undefined ? board.recent : board.recent.filter((c) => c.id !== removed);
  if (result.completion && !recent.some((c) => c.id === result.completion!.id)) recent = [result.completion, ...recent];
  return { ...board, tasks, recent };
}

export type SyncResult = OutboxResult<TickAction>;

/**
 * Send the person's waiting ticks, oldest first; stops at the first connection problem.
 * ``onSent`` gets each answer before the tick leaves the queue, so the list never jumps back.
 * A tick taken back while it was on its way is undone at once.
 */
export function syncTicks(
  userId: number,
  onSent: (queued: QueuedTick, outcome: Outcome) => void,
  onUndone: (groupId: number, result: TaskResult, completionId: number) => void,
): Promise<SyncResult> {
  return outbox.sync(userId, send, (queued, outcome) => {
    const completionId = 'result' in outcome ? outcome.result.completion?.id : undefined;
    if (takenBack.delete(queued.id) && completionId !== undefined) {
      onSent(queued, outcome);
      void undoCompletion(queued.groupId, completionId).then((result) => onUndone(queued.groupId, result, completionId), () => undefined);
      return;
    }
    if (completionId !== undefined) written.set(queued.id, completionId);
    onSent(queued, outcome);
  });
}

/** Why the server refused a tick, as an error that errorText() can describe. */
export const tickError = (queued: QueuedTick) => queuedError(queued);

/** For tests */
export function resetTicksForTests(): void {
  outbox.reset();
  written.clear();
  takenBack.clear();
}
