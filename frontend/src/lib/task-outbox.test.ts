import { beforeEach, describe, expect, it, vi } from 'vitest';
import { task } from '../test/tasks';
import {
  allTicks,
  applyOutcome,
  applyTicks,
  queueTick,
  resetTicksForTests,
  retryTick,
  syncTicks,
  takeBack,
  type TickAction,
} from './task-outbox';
import { presenceOf } from './tasks';
import type { Board, Completion } from './types';

const TODAY = '2026-12-01';
const here = presenceOf(TODAY, new Set([1, 2]));
const board = (tasks = [task()]): Board => ({ today: TODAY, lists: [], tasks, recent: [], absences: [] });
const done = (change: Partial<TickAction> = {}): TickAction => ({
  kind: 'done', taskId: 10, version: 4, occurrence: TODAY, on: TODAY, doneBy: null, ...change,
});
const entry = (change: Partial<Completion> = {}): Completion => ({
  id: 99, task_id: 10, list_id: 1, task_title: 'Bad putzen', kind: 'done', occurrence: TODAY,
  done_on: TODAY, done_at: `${TODAY}T07:00:00`, done_by: 2, recorded_by: 2, ...change,
});

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
const conflict = (last: Completion | null) =>
  answer(409, { detail: { code: 'changed_elsewhere', message: 'x', params: { version: 5, last_completion: last } } });

const stored = new Map<string, string>();

beforeEach(() => {
  stored.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  resetTicksForTests();
  vi.stubGlobal('fetch', vi.fn());
  vi.stubGlobal('window', { dispatchEvent: () => true });
});

describe('the board as it is shown', () => {
  it('applies waiting ticks one after the other', () => {
    queueTick(1, 7, done());
    queueTick(1, 7, done({ version: 5, occurrence: '2026-12-08' }));
    const shown = applyTicks(board(), allTicks(), here, 1);
    expect([shown.tasks[0].due_on, shown.tasks[0].version]).toEqual(['2026-12-15', 6]);
  });

  it('does not apply a tick to a newer version', () => {
    queueTick(1, 7, done());
    const answered = board([task({ version: 5, due_on: '2026-12-08' })]);
    expect(applyTicks(answered, allTicks(), here, 1)).toBe(answered);
  });

  it('puts the answer in, and drops a deleted task', () => {
    const result = { task: task({ version: 5, due_on: '2026-12-08' }), completion: entry() };
    const after = applyOutcome(board(), { result });
    expect([after.tasks[0].due_on, after.recent.map((c) => c.id)]).toEqual(['2026-12-08', [99]]);
    expect(applyOutcome(board(), { gone: 10 }).tasks).toEqual([]);
  });
});

describe('sending', () => {
  it('sends the tick with its key, and remembers the entry for undo', async () => {
    const queued = queueTick(1, 7, done({ doneBy: 3 }));
    vi.mocked(fetch).mockResolvedValueOnce(answer(200, { task: task({ version: 5 }), completion: entry() }));
    const sent = vi.fn();
    const result = await syncTicks(1, sent, vi.fn());
    expect(result.sent).toBe(1);
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toBe('/api/v1/groups/7/tasks/10/done');
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(queued.id);
    expect(JSON.parse(String(init?.body))).toEqual({ version: 4, occurrence: TODAY, done_on: TODAY, done_by: 3 });
    expect(takeBack(queued.id)).toEqual({ completionId: 99 });
  });

  it('drops a tick someone else beat it to, on the same date', async () => {
    queueTick(1, 7, done());
    vi.mocked(fetch).mockResolvedValueOnce(conflict(entry()));
    const sent = vi.fn();
    await syncTicks(1, sent, vi.fn());
    expect(sent.mock.calls[0][1]).toEqual({ already: entry() });
    expect(allTicks()).toEqual([]);
  });

  it('keeps a tick refused for another reason, to be taken over', async () => {
    const queued = queueTick(1, 7, done());
    vi.mocked(fetch).mockResolvedValueOnce(conflict(entry({ occurrence: '2026-11-24' })));
    const result = await syncTicks(1, vi.fn(), vi.fn());
    expect(result.failed.map((q) => q.id)).toEqual([queued.id]);
    retryTick(queued.id, task({ version: 7, due_on: '2026-12-08' }));
    expect(allTicks()[0]).toMatchObject({ error: undefined, action: { version: 7, occurrence: '2026-12-08' } });
  });

  it('keeps everything without a connection', async () => {
    queueTick(1, 7, done());
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const result = await syncTicks(1, vi.fn(), vi.fn());
    expect([result.sent, result.failed.length, allTicks().length]).toEqual([0, 0, 1]);
  });
});

describe('taking a tick back', () => {
  it('takes a waiting tick out of the queue', () => {
    const queued = queueTick(1, 7, done());
    expect(takeBack(queued.id)).toEqual({ waiting: true });
    expect(allTicks()).toEqual([]);
  });

  it('undoes a tick taken back while it was on its way', async () => {
    const queued = queueTick(1, 7, done());
    let arrive: (response: Response) => void = () => undefined;
    vi.mocked(fetch)
      .mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)))
      .mockResolvedValueOnce(answer(200, { task: task({ version: 6 }), completion: null }));
    const undone = vi.fn();
    const sending = syncTicks(1, vi.fn(), undone);
    expect(takeBack(queued.id)).toEqual({ waiting: true });
    arrive(answer(200, { task: task({ version: 5 }), completion: entry() }));
    await sending;
    await vi.waitFor(() => expect(undone).toHaveBeenCalledOnce());
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toBe('/api/v1/groups/7/completions/99/undo');
  });
});
