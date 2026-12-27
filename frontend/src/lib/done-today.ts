/**
 * What was ticked off on the household's day, newest first: the entries of the log the server
 * sent with the board, and before them the ticks still waiting on this device.
 */
import type { QueuedTick } from './task-outbox';
import type { Filter } from './tasks';
import type { Completion, Task } from './types';

export interface DoneEntry {
  key: string;
  title: string;
  kind: 'done' | 'skipped';
  /** Whom it counts for; null while it waits here, and when skipped */
  doneBy: number | null;
  /** Who tapped */
  recordedBy: number | null;
  /** The entry of the log, once the server wrote it */
  completionId: number | null;
  /** The tick while it waits on this device */
  queuedId: string | null;
  /** Only the latest entry of a task can be taken back */
  latest: boolean;
}

export function doneToday(
  recent: Completion[],
  pending: QueuedTick[],
  tasks: Pick<Task, 'id' | 'title'>[],
  today: string,
  filter: Filter,
  me: number,
): DoneEntry[] {
  // "Open to anyone" asks what is still to do; what is done has someone's name on it
  if (filter === 'open') return [];
  const seen = new Set<number>();
  const first = (taskId: number | null) => {
    if (taskId === null || seen.has(taskId)) return false;
    seen.add(taskId);
    return true;
  };
  const entries: DoneEntry[] = [];
  // The queue is oldest first
  for (const queued of [...pending].reverse()) {
    const action = queued.action;
    if (action.on !== today) continue;
    entries.push({
      key: `q${queued.id}`,
      title: tasks.find((task) => task.id === action.taskId)?.title ?? '',
      kind: action.kind === 'skip' ? 'skipped' : 'done',
      doneBy: null,
      recordedBy: me,
      completionId: null,
      queuedId: queued.id,
      latest: first(action.taskId),
    });
  }
  for (const entry of recent) {
    if (entry.done_on !== today) continue;
    const latest = first(entry.task_id);
    const mine = entry.done_by === me || (entry.kind === 'skipped' && entry.recorded_by === me);
    if (filter === 'mine' && !mine) continue;
    entries.push({
      key: `c${entry.id}`,
      title: entry.task_title,
      kind: entry.kind,
      doneBy: entry.done_by,
      recordedBy: entry.recorded_by,
      completionId: entry.id,
      queuedId: null,
      latest,
    });
  }
  return entries;
}
