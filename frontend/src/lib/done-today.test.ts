import { describe, expect, it } from 'vitest';
import { doneToday } from './done-today';
import type { QueuedTick } from './task-outbox';
import type { Completion } from './types';

const TODAY = '2026-12-01';
const ME = 1;
const SAM = 2;

const entry = (change: Partial<Completion>): Completion => ({
  id: 1,
  task_id: 10,
  list_id: 1,
  task_title: 'Bad putzen',
  kind: 'done',
  occurrence: TODAY,
  done_on: TODAY,
  done_at: `${TODAY}T08:00:00`,
  done_by: ME,
  recorded_by: ME,
  ...change,
});

const waiting = (id: string, taskId: number, on = TODAY, kind: 'done' | 'skip' = 'done') =>
  ({ id, userId: ME, groupId: 1, action: { kind, taskId, version: 1, occurrence: on, on, doneBy: null } }) as QueuedTick;

const tasks = [{ id: 10, title: 'Bad putzen' }, { id: 11, title: 'Müll raus' }];

describe('done today', () => {
  it('shows only the entries of the household\'s day', () => {
    const recent = [entry({ id: 2 }), entry({ id: 1, task_id: 11, done_on: '2026-11-30' })];
    expect(doneToday(recent, [], tasks, TODAY, 'all', ME).map((e) => e.key)).toEqual(['c2']);
  });

  it('puts the ticks that wait on this device first, the newest on top', () => {
    const entries = doneToday([entry({ id: 5 })], [waiting('a', 11), waiting('b', 12)], tasks, TODAY, 'all', ME);
    expect(entries.map((e) => e.key)).toEqual(['qb', 'qa', 'c5']);
    expect(entries[1]).toMatchObject({ title: 'Müll raus', queuedId: 'a', completionId: null, kind: 'done' });
  });

  it('lets only the latest entry of a task be taken back', () => {
    const recent = [entry({ id: 3 }), entry({ id: 2, task_id: 11 }), entry({ id: 1 })];
    expect(doneToday(recent, [], tasks, TODAY, 'all', ME).map((e) => e.latest)).toEqual([true, true, false]);
    // A tick waiting here is the latest of its task
    expect(doneToday(recent, [waiting('a', 10)], tasks, TODAY, 'all', ME).map((e) => e.latest)).toEqual([true, false, true, false]);
  });

  it('shows what counts for the person under "mine", and what they skipped', () => {
    const recent = [
      entry({ id: 4, done_by: SAM }),
      entry({ id: 3, task_id: 11, done_by: ME, recorded_by: SAM }),
      entry({ id: 2, task_id: 12, kind: 'skipped', done_by: null, recorded_by: ME }),
      entry({ id: 1, task_id: 13, kind: 'skipped', done_by: null, recorded_by: SAM }),
    ];
    expect(doneToday(recent, [], tasks, TODAY, 'mine', ME).map((e) => e.key)).toEqual(['c3', 'c2']);
  });

  it('keeps "latest" right when the newer entry is someone else\'s', () => {
    const recent = [entry({ id: 2, done_by: SAM }), entry({ id: 1, done_by: ME })];
    expect(doneToday(recent, [], tasks, TODAY, 'mine', ME)).toMatchObject([{ key: 'c1', latest: false }]);
  });

  it('shows nothing under "open to anyone"', () => {
    expect(doneToday([entry({})], [waiting('a', 11)], tasks, TODAY, 'open', ME)).toEqual([]);
  });

  it('leaves out ticks made for an earlier day', () => {
    expect(doneToday([], [waiting('a', 11, '2026-11-30')], tasks, TODAY, 'all', ME)).toEqual([]);
  });
});
