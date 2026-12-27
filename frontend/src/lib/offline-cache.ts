/**
 * What the app needs without a connection is kept on this device and restored when the app
 * starts: the account, the balances over all groups, and of each group its members, balances and
 * latest entries, so the app also opens without a signal.
 */
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { Me } from './types';

export const CACHE_KEY = 'app:cache';
const VERSION = 3;

interface Saved {
  v: number;
  queries: { key: QueryKey; data: unknown; updatedAt: number }[];
}

export function isKept(key: QueryKey): boolean {
  if (key.length === 1) return key[0] === 'me' || key[0] === 'overview';
  if (key[0] !== 'group') return false;
  // The group itself (the path '' of useGroupQuery) and its balances; the list only without a filter
  return key.length === 3 ? key[2] === '' || key[2] === '/balances' : key.length === 4 && key[2] === 'entries' && key[3] === '';
}

/** Of a list loaded page by page only the first page: the rest is loaded again when someone gets there. */
function firstPage(data: unknown): unknown {
  const list = data as { pages?: unknown[]; pageParams?: unknown[] };
  if (!Array.isArray(list?.pages) || !Array.isArray(list.pageParams)) return data;
  return { pages: list.pages.slice(0, 1), pageParams: list.pageParams.slice(0, 1) };
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Before the first render: the last known state, refreshed by the queries as usual. */
export function restoreCache(queryClient: QueryClient): void {
  try {
    const raw = storage()?.getItem(CACHE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Saved;
    if (saved.v !== VERSION) return;
    for (const { key, data, updatedAt } of saved.queries) {
      if (isKept(key)) queryClient.setQueryData(key, data, { updatedAt });
    }
    // Shown at once, but never taken as fresh: the first use loads them again. Otherwise a state
    // saved less than staleTime ago (e.g. the account just before confirming its address in
    // another tab or on the invitation page) would stay on screen after a reload.
    void queryClient.invalidateQueries({ predicate: (query) => isKept(query.queryKey), refetchType: 'none' });
  } catch {
    // A broken cache only means a normal start
  }
}

export function clearCache(): void {
  try {
    storage()?.removeItem(CACHE_KEY);
  } catch {
    // nothing to remove
  }
}

/** Keep the cache up to date; returns the unsubscribe function. */
export function persistCache(queryClient: QueryClient): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let userId = queryClient.getQueryData<Me | null>(['me'])?.id ?? null;

  const save = () => {
    timer = undefined;
    // Logged out or session expired: keep what is there (the same person logs in again),
    // logging out removes it explicitly
    if (!queryClient.getQueryData<Me | null>(['me'])) return;
    // Also queries whose last refresh failed (offline): their data is still the last known state
    const queries = queryClient
      .getQueryCache()
      .getAll()
      .filter((query) => query.state.data !== undefined && isKept(query.queryKey))
      .map((query) => ({ key: query.queryKey, data: firstPage(query.state.data), updatedAt: query.state.dataUpdatedAt }));
    try {
      storage()?.setItem(CACHE_KEY, JSON.stringify({ v: VERSION, queries } satisfies Saved));
    } catch {
      // Storage full or blocked: the app works, only not offline
    }
  };

  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success' || !isKept(event.query.queryKey)) return;
    if (event.query.queryKey[0] === 'me') {
      const id = (event.query.state.data as Me | null | undefined)?.id ?? null;
      // Someone else logged in on this device: nothing of the previous person stays
      if (id !== null && userId !== null && id !== userId) {
        queryClient.removeQueries({ queryKey: ['group'] });
        queryClient.removeQueries({ queryKey: ['overview'] });
      }
      if (id !== null) userId = id;
    }
    timer ??= setTimeout(save, 500);
  });
}
