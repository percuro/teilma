import { DEFAULT_RULE } from '../lib/recurrence';
import type { Task } from '../lib/types';

/** A weekly task due on Tuesday, 1 December 2026, for tests. Kept as shown unless said otherwise. */
export function task(change: Partial<Task> = {}): Task {
  const made: Task = {
    stored_series_due: null,
    stored_due_on: null,
    id: 10,
    list_id: 1,
    title: 'Bad putzen',
    note: null,
    rule: { ...DEFAULT_RULE, freq: 'week' },
    anchor_on: '2026-11-03',
    series_due: '2026-12-01',
    due_on: '2026-12-01',
    last_done_on: null,
    closed: false,
    assign_mode: 'open',
    assignee_id: null,
    rotation: [],
    rotation_pos: 0,
    status: 'today',
    overdue_days: 0,
    missed: 0,
    version: 4,
    resume_on: null,
    rest: null,
    ...change,
  };
  return {
    ...made,
    stored_series_due: change.stored_series_due !== undefined ? change.stored_series_due : made.series_due,
    stored_due_on: change.stored_due_on !== undefined ? change.stored_due_on : made.due_on,
  };
}
