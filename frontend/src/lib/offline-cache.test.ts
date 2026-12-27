import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { CACHE_KEY, isKept, restoreCache } from './offline-cache';

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('restoreCache', () => {
  it('shows the last known account at once, but loads it again on first use', () => {
    // Saved a moment ago: younger than any staleTime
    const me = { id: 7, username: 'kim', email: null };
    store.set(CACHE_KEY, JSON.stringify({ v: 3, queries: [{ key: ['me'], data: me, updatedAt: Date.now() }] }));
    const client = new QueryClient();
    restoreCache(client);
    expect(client.getQueryData(['me'])).toEqual(me);
    expect(client.getQueryState(['me'])?.isInvalidated).toBe(true);
  });

  it('ignores what it does not keep and other versions', () => {
    const queries = [{ key: ['group', 1, '/audit'], data: [{ id: 5 }], updatedAt: Date.now() }];
    store.set(CACHE_KEY, JSON.stringify({ v: 3, queries }));
    const client = new QueryClient();
    restoreCache(client);
    expect(client.getQueryData(['group', 1, '/audit'])).toBeUndefined();
    store.set(CACHE_KEY, JSON.stringify({ v: 1, queries: [{ key: ['me'], data: {}, updatedAt: 0 }] }));
    restoreCache(client);
    expect(client.getQueryData(['me'])).toBeUndefined();
  });
});

describe('isKept', () => {
  it('keeps the account, the balances and the latest entries of a group', () => {
    for (const key of [['me'], ['overview'], ['group', 1, ''], ['group', 1, '/balances'], ['group', 1, 'entries', '']]) {
      expect(isKept(key), key.join(' ')).toBe(true);
    }
    for (const key of [['group', 1, '/audit'], ['group', 1, 'entries', 'q=x'], ['group', 1, 'entry', 7], ['group', 1, '/payout/2'], ['meta']]) {
      expect(isKept(key), key.join(' ')).toBe(false);
    }
  });
});
