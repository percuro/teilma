import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import type { AuditPage, Balances, Entry, EntryPage, Group, Overview, Rate, Recurring } from '../lib/types';

export function useGroupId(): number {
  const { groupId } = useParams();
  return Number(groupId);
}

/** Whether the group id in the URL is a usable number (not "abc" or a leftover path). */
export const isValidGroupId = (gid: number) => Number.isInteger(gid) && gid > 0;

/** Covers the group itself and everything loaded for it. */
export const groupKey = (gid: number) => ['group', gid] as const;
/** What the person gets and owes over all groups */
export const OVERVIEW_KEY = ['overview'] as const;

/** After a change in a group: everything that shows it is loaded again. */
export const refreshGroup = (queryClient: QueryClient, gid: number) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: groupKey(gid) }),
    queryClient.invalidateQueries({ queryKey: OVERVIEW_KEY }),
  ]);

export function useGroupQuery<T>(path: string, enabled = true) {
  const gid = useGroupId();
  return useQuery({
    queryKey: [...groupKey(gid), path],
    queryFn: () => apiFetch<T>(`/v1/groups/${gid}${path}`),
    enabled: isValidGroupId(gid) && enabled,
  });
}

export const useOverview = () => useQuery({ queryKey: OVERVIEW_KEY, queryFn: () => apiFetch<Overview>('/v1/overview') });
export const useGroup = () => useGroupQuery<Group>('');
export const useBalances = () => useGroupQuery<Balances>('/balances');
export const useRecurring = () => useGroupQuery<Recurring[]>('/recurring');

/** The entries, newest first, page by page; `filter` is the query of the address (q, category, person). */
export function useEntries(filter: string) {
  const gid = useGroupId();
  return useInfiniteQuery({
    queryKey: [...groupKey(gid), 'entries', filter],
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(filter);
      if (pageParam) query.set('before', pageParam);
      return apiFetch<EntryPage>(`/v1/groups/${gid}/entries${query.size > 0 ? `?${query}` : ''}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    placeholderData: keepPreviousData,
  });
}

/** One entry; what the list already knows shows at once and stays without a connection. */
export function useEntry(id: number) {
  const gid = useGroupId();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: [...groupKey(gid), 'entry', id],
    queryFn: () => apiFetch<Entry>(`/v1/groups/${gid}/entries/${id}`),
    enabled: Number.isInteger(id) && id > 0,
    initialData: () => {
      const lists = queryClient.getQueriesData<InfiniteData<EntryPage>>({ queryKey: [...groupKey(gid), 'entries'] });
      return lists.flatMap(([, list]) => list?.pages ?? []).flatMap((page) => page.items).find((entry) => entry.id === id);
    },
    initialDataUpdatedAt: 0,
  });
}

/** What happened in the group, or to one entry of it; newest first. */
export function useAudit(entry?: number) {
  const gid = useGroupId();
  return useInfiniteQuery({
    queryKey: [...groupKey(gid), 'audit', entry ?? 'all'],
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams();
      if (entry !== undefined) query.set('entry', String(entry));
      if (pageParam !== null) query.set('before', String(pageParam));
      return apiFetch<AuditPage>(`/v1/groups/${gid}/audit${query.size > 0 ? `?${query}` : ''}`);
    },
    initialPageParam: null as number | null,
    getNextPageParam: (page) => page.next,
  });
}

/** The reference rate of a day; not asked for as long as the currency is the group's own. */
export function useRate(currency: string, day: string, enabled: boolean) {
  const gid = useGroupId();
  return useQuery({
    queryKey: ['rate', gid, currency, day],
    queryFn: () => apiFetch<Rate>(`/v1/groups/${gid}/rate?${new URLSearchParams({ currency, date: day })}`),
    enabled: enabled && /^\d{4}-\d\d-\d\d$/.test(day),
    // A rate of the past does not change; today's may still come
    staleTime: 10 * 60_000,
  });
}

/**
 * Write to the group, then reload all of its data. What is passed to `mutate` runs after that, and only
 * if the component is still there; where the reload takes it away, await `mutateAsync`.
 */
export function useGroupMutation<TVars, TResult = unknown>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: (vars: TVars) => string,
  body?: (vars: TVars) => unknown,
) {
  const gid = useGroupId();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: TVars) =>
      apiFetch<TResult>(`/v1/groups/${gid}${path(vars)}`, {
        method,
        body: body ? JSON.stringify(body(vars)) : undefined,
      }),
    onSuccess: () => refreshGroup(queryClient, gid),
  });
}
