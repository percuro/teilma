import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../lib/api';
import { newKey } from '../lib/ids';
import type { TaskList, TaskResult } from '../lib/types';
import { boardKey } from './useBoard';
import { useGroupId } from './useGroupData';

/** A task typed in one line. */
export interface QuickTask {
  listId: number;
  title: string;
  key: string;
  /** The day it is due; none: some day */
  dueOn?: string | null;
  /** Whose it is; none: anyone's */
  assigneeId?: number | null;
}

/** Changing lists, and adding a task in one line; the board follows. */
export function useListActions() {
  const gid = useGroupId();
  const queryClient = useQueryClient();
  const base = `/v1/groups/${gid}`;
  const reload = () => queryClient.invalidateQueries({ queryKey: boardKey(gid) });
  const json = (body: unknown) => JSON.stringify(body);

  const create = useMutation({
    mutationFn: (name: string) => apiFetch<TaskList>(`${base}/lists`, { method: 'POST', body: json({ name }) }),
    onSuccess: reload,
  });
  const update = useMutation({
    mutationFn: ({ list, ...change }: { list: TaskList; name?: string; archived?: boolean }) =>
      apiFetch<TaskList>(`${base}/lists/${list.id}`, { method: 'PATCH', body: json({ version: list.version, ...change }) }),
    onSuccess: reload,
  });
  const order = useMutation({
    mutationFn: (listIds: number[]) => apiFetch<TaskList[]>(`${base}/lists/order`, { method: 'PUT', body: json({ list_ids: listIds }) }),
    onSuccess: reload,
  });
  const remove = useMutation({
    mutationFn: (list: TaskList) => apiFetch<void>(`${base}/lists/${list.id}`, { method: 'DELETE' }),
    onSuccess: reload,
  });
  // A one-off task: for some day and anyone, unless a day or a person is given. The key makes
  // a second Enter after a lost answer harmless
  const quickAdd = useMutation({
    mutationFn: ({ listId, title, key, dueOn, assigneeId }: QuickTask) =>
      apiFetch<TaskResult['task']>(`${base}/tasks`, {
        method: 'POST',
        body: json({
          list_id: listId,
          title,
          ...(dueOn ? { due_on: dueOn } : {}),
          ...(assigneeId ? { assign_mode: 'person', assignee_id: assigneeId } : {}),
        }),
        headers: { 'Idempotency-Key': key },
      }),
    onSuccess: reload,
  });
  return { create, update, order, remove, quickAdd, newKey };
}
