import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canKeepPhotos,
  discardDraftPhotos,
  discardUserPhotos,
  memoryPhotoStore,
  queuedPhotos,
  queuePhotos,
  setPhotoStoreForTests,
  syncPhotos,
} from './photo-outbox';
import { drafts } from './drafts';
import { fitWithin } from './receipts';
import { syncAll } from './sync';
import type { Entry, ExpenseWrite } from './types';

const expense: ExpenseWrite = {
  title: 'Pizza', note: null, category: 'eating_out', date: '2026-11-25', amount_cents: 2000, currency: 'EUR',
  payers: [{ user_id: 7, amount_cents: 2000 }], method: 'equal', shares: [{ user_id: 7 }, { user_id: 8 }],
};
const saved = (id: number, change: Partial<Entry> = {}): Entry => ({
  ...expense, id, kind: 'expense', rate: null, rate_source: 'none', rate_date: null, total_cents: 2000, receipts: [], version: 1, recurring_id: null,
  source: null, created_by: 7, created_at: '', updated_at: null, deleted_at: null, deleted_by: null,
  payers: [{ user_id: 7, amount_cents: 2000, total_cents: 2000 }],
  shares: [{ user_id: 7, value: null, total_cents: 1000 }, { user_id: 8, value: null, total_cents: 1000 }], ...change,
});
const blob = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
const photo = (key: string, entryId: number | null, draftId: string | null, userId = 7) => ({
  key, userId, groupId: 1, entryId, draftId, blob: blob(),
});

function respond(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setPhotoStoreForTests(memoryPhotoStore());
  drafts.clear(7);
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('window', { dispatchEvent: () => true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('navigator', { language: '', languages: [] });
  setPhotoStoreForTests(null);
});

describe('shrinking', () => {
  it('fits the longer side and keeps the proportions', () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1200, height: 1600 });
  });

  it('never makes a photo larger', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });
});

describe('waiting photos', () => {
  it('sends a photo of a saved entry with its key as Idempotency-Key', async () => {
    await queuePhotos([photo('photo-key-1', 12, null)]);
    fetchMock.mockResolvedValueOnce(respond(201, { id: 5 }));

    const result = await syncPhotos(7);

    expect(result.sent.map((p) => p.key)).toEqual(['photo-key-1']);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/groups/1/entries/12/receipts');
    const headers = new Headers(init.headers);
    expect(headers.get('Idempotency-Key')).toBe('photo-key-1');
    expect(headers.get('Content-Type')).toBe('image/jpeg');
    expect(init.body).toBeInstanceOf(Blob);
    expect(await queuedPhotos()).toEqual([]);
  });

  it('keeps the photo when there is no connection, drops it when the server refuses', async () => {
    await queuePhotos([photo('photo-key-1', 12, null)]);
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect((await syncPhotos(7)).sent).toEqual([]);
    expect(await queuedPhotos()).toHaveLength(1);

    fetchMock.mockResolvedValueOnce(respond(409, { detail: { code: 'limit_reached', params: { limit: 'receipt_mb_per_group', max: 1 }, message: 'x' } }));
    const result = await syncPhotos(7);
    expect(result.failed.map((f) => f.error.code)).toEqual(['limit_reached']);
    expect(await queuedPhotos()).toEqual([]);
  });

  it('waits for its draft and goes once the draft is saved', async () => {
    const draft = drafts.put(7, 1, expense);
    await queuePhotos([photo('photo-key-1', null, draft.id), photo('photo-key-2', null, draft.id)]);
    expect((await syncPhotos(7)).sent).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(respond(201, saved(42)));
    fetchMock.mockImplementation(async () => respond(201, { id: 1 }));
    const result = await syncAll(7);
    expect([result.sent, [...result.groups]]).toEqual([1, [1]]);
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      '/api/v1/groups/1/expenses', '/api/v1/groups/1/entries/42/receipts', '/api/v1/groups/1/entries/42/receipts',
    ]);
    expect([drafts.all(), await queuedPhotos()]).toEqual([[], []]);
  });

  it('goes with a discarded draft, and with the person on logout', async () => {
    await queuePhotos([photo('photo-key-1', null, 'draft-0001'), photo('photo-key-2', 3, null), photo('photo-key-3', 3, null, 8)]);
    await discardDraftPhotos('draft-0001');
    expect((await queuedPhotos()).map((p) => p.key).sort()).toEqual(['photo-key-2', 'photo-key-3']);
    await discardUserPhotos(7);
    expect((await queuedPhotos()).map((p) => p.key)).toEqual(['photo-key-3']);
  });

  it('drops photos of a draft that no longer exists', async () => {
    await queuePhotos([photo('photo-key-1', null, 'gone-draft')]);
    await syncPhotos(7);
    expect(await queuedPhotos()).toEqual([]);
  });

  it('reports when the device cannot keep photos', async () => {
    setPhotoStoreForTests(null);
    expect(canKeepPhotos()).toBe(false);
    expect(await queuePhotos([photo('photo-key-1', 12, null)])).toBe(false);
  });
});

describe('order', () => {
  it('sends photos picked together in the order they were picked', async () => {
    await queuePhotos([photo('zzzz-first', 12, null), photo('aaaa-second', 12, null)]);
    fetchMock.mockImplementation(async () => respond(201, { id: 1 }));
    const result = await syncPhotos(7);
    expect(result.sent.map((p) => p.key)).toEqual(['zzzz-first', 'aaaa-second']);
  });
});

describe('waiting expenses', () => {
  const replayed = { 'Idempotent-Replayed': 'true' };
  const calls = () => fetchMock.mock.calls.map(([url, init]) => `${(init as RequestInit).method} ${url}`);

  it('stays without a connection, and with its reason when the server refuses it', async () => {
    const draft = drafts.put(7, 1, expense);
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect((await syncAll(7)).sent).toBe(0);
    expect(drafts.all()).toEqual([draft]);
    expect(new Headers((fetchMock.mock.calls[0][1] as RequestInit).headers).get('Idempotency-Key')).toBe(draft.id);

    fetchMock.mockResolvedValueOnce(respond(422, { detail: { code: 'rate_missing', params: {}, message: 'x' } }));
    expect((await syncAll(7)).refused.map((d) => d.id)).toEqual([draft.id]);
    expect(drafts.all()[0].error?.status).toBe(422);
    // Not sent again until someone changes it
    await syncAll(7);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is one expense, however often it is changed, and goes with the person on logout', () => {
    const draft = drafts.put(7, 1, expense);
    const other = drafts.put(8, 1, expense);
    drafts.put(7, 1, { ...expense, title: 'Pasta' }, draft.id);
    expect(drafts.all().map((d) => [d.id, d.action.title])).toEqual([[draft.id, 'Pasta'], [other.id, 'Pizza']]);
    drafts.clear(7);
    expect(drafts.all()).toEqual([other]);
    drafts.clear(8);
  });

  it('is not saved twice when only the answer got lost', async () => {
    drafts.put(7, 1, expense);
    fetchMock.mockResolvedValueOnce(respond(200, saved(42), replayed));
    expect((await syncAll(7)).sent).toBe(1);
    expect(calls()).toEqual(['POST /api/v1/groups/1/expenses']);
  });

  it('brings what was changed since then along', async () => {
    drafts.put(7, 1, { ...expense, title: 'Pizza for two' });
    fetchMock.mockResolvedValueOnce(respond(200, saved(42), replayed)).mockResolvedValueOnce(respond(200, saved(42, { version: 2 })));
    await syncAll(7);
    expect(calls()).toEqual(['POST /api/v1/groups/1/expenses', 'PUT /api/v1/groups/1/expenses/42']);
    expect(JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string)).toMatchObject({ title: 'Pizza for two', version: 1 });
  });

  it('leaves alone what someone else changed or deleted meanwhile', async () => {
    for (const change of [{ version: 2 }, { deleted_at: '2026-11-26T08:00:00' }]) {
      drafts.put(7, 1, { ...expense, title: 'Pizza for two' });
      fetchMock.mockResolvedValueOnce(respond(200, saved(42, change), replayed));
      expect((await syncAll(7)).sent).toBe(1);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
