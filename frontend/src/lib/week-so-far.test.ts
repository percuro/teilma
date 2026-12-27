import { describe, expect, it } from 'vitest';
import type { QueuedTick } from './task-outbox';
import type { Completion, Task } from './types';
import { weekSoFar } from './week-so-far';

// A Wednesday
const TODAY = '2026-12-09';
const ME = 1;

const done = (done_on: string, done_by = ME, kind: Completion['kind'] = 'done') => ({ kind, done_on, done_by }) as Completion;
const task = (due_on: string | null, change: Partial<Task> = {}) => ({ due_on, closed: false, status: 'soon', assignee_id: ME, ...change }) as Task;
const sums = (days: ReturnType<typeof weekSoFar>) => days.map((entry) => `${entry.done}/${entry.all}`);

describe('this week', () => {
  it('counts Monday to Sunday: what is done, and what is still due', () => {
    const days = weekSoFar([done('2026-12-07'), done('2026-12-07'), done('2026-12-06')], [], [task('2026-12-09'), task('2026-12-13'), task('2026-12-14')], TODAY, 'all', ME);
    expect(days[0].day).toBe('2026-12-07');
    expect(sums(days)).toEqual(['2/2', '0/0', '0/1', '0/0', '0/0', '0/0', '0/1']);
  });

  it('puts what is overdue on today and leaves out what rests, is closed, skipped or without a date', () => {
    const tasks = [task('2026-12-01'), task('2026-12-10', { status: 'paused' }), task('2026-12-10', { closed: true }), task(null)];
    expect(sums(weekSoFar([done('2026-12-08', ME, 'skipped')], [], tasks, TODAY, 'all', ME))).toEqual(['0/0', '0/0', '0/1', '0/0', '0/0', '0/0', '0/0']);
  });

  it('follows the choice of whose tasks are shown, and counts a tick that waits on this device', () => {
    const waiting = [{ action: { kind: 'done', on: TODAY } }] as QueuedTick[];
    const recent = [done('2026-12-07'), done('2026-12-07', 2)];
    const tasks = [task('2026-12-11', { assignee_id: 2 })];
    expect(sums(weekSoFar(recent, waiting, tasks, TODAY, 'mine', ME))).toEqual(['1/1', '0/0', '1/1', '0/0', '0/0', '0/0', '0/0']);
    expect(sums(weekSoFar(recent, waiting, tasks, TODAY, 'all', ME))).toEqual(['2/2', '0/0', '1/1', '0/0', '0/1', '0/0', '0/0']);
  });
});
