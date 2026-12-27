import { addDays, weekStart } from './dates';
import type { QueuedTick } from './task-outbox';
import { shown, type Filter } from './tasks';
import type { Completion, Task } from './types';

export interface WeekDay {
  day: string;
  done: number;
  /** Done, and what is still due on it; what is overdue counts on today */
  all: number;
}

/**
 * This week, Monday to Sunday, as the server counts it for other apps (today_service.day_of): what was
 * ticked off, and what is still due by its Sunday. What repeats counts once, with its next date; what
 * rests or was skipped does not count. Worked out on the device, so it also holds without a connection.
 */
export function weekSoFar(recent: Completion[], pending: QueuedTick[], tasks: Task[], today: string, filter: Filter, me: number): WeekDay[] {
  const monday = weekStart(today);
  const days: WeekDay[] = Array.from({ length: 7 }, (_, index) => ({ day: addDays(monday, index), done: 0, all: 0 }));
  const on = (day: string) => days.find((entry) => entry.day === day);
  const count = (day: string) => {
    const entry = on(day);
    if (!entry) return;
    entry.done += 1;
    entry.all += 1;
  };
  // "Open to anyone" asks what is still to do; what is done has someone's name on it
  if (filter !== 'open') {
    for (const entry of recent) if (entry.kind === 'done' && (filter === 'all' || entry.done_by === me)) count(entry.done_on);
    for (const { action } of pending) if (action.kind === 'done') count(action.on);
  }
  for (const task of tasks) {
    if (task.closed || !task.due_on || task.status === 'paused' || !shown(task, filter, me)) continue;
    const entry = on(task.due_on < today ? today : task.due_on);
    if (entry) entry.all += 1;
  }
  return days;
}
