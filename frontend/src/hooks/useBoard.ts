import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../lib/api';
import { todayIn } from '../lib/dates';
import { onDay, presenceOf, upgradeBoard } from '../lib/tasks';
import {
  allTicks,
  applyOutcome,
  applyTicks,
  queueTick,
  subscribeTicks,
  syncTicks,
  withResult,
  type QueuedTick,
  type TickAction,
} from '../lib/task-outbox';
import type { Board, Completion, Group, Task, TaskResult } from '../lib/types';
import { useFeedback } from '../components/feedback-context';
import { useT } from '../i18n';
import { groupDataKey, groupKey, isValidGroupId, useGroup, useGroupId } from './useGroupData';
import { useSession } from './useSession';

export const boardKey = (gid: number) => [...groupKey(gid), '/board'] as const;

// Someone else may tick off the same task: the board follows every 30 s and on focus
const POLL_MS = 30_000;

/** The household's day now (the server's answer may be from before midnight). */
export function groupToday(group: Group | undefined, fallback: string): string {
  if (!group) return fallback;
  try {
    return todayIn(group.effective_timezone, new Date(), group.day_end_hour);
  } catch {
    return group.today;
  }
}

/** Members still in the household: only they can be credited or take a turn. */
export function activeIds(group: Group | undefined): ReadonlySet<number> {
  return new Set(group?.members.filter((m) => m.active).map((m) => m.user_id) ?? []);
}

/** Put a task as the server sent it into the board. */
export function usePutResult() {
  const queryClient = useQueryClient();
  return useCallback(
    (gid: number, result: TaskResult, removed?: number) =>
      queryClient.setQueryData<Board>(boardKey(gid), (board) => (board ? withResult(board, result, removed) : board)),
    [queryClient],
  );
}

/**
 * Sends what waits in the queue of ticks and puts each answer into the board. A tick someone
 * else beat this device to is dropped, and the person told.
 */
export function useTaskSync() {
  const t = useT();
  const me = useSession();
  const queryClient = useQueryClient();
  const { toast } = useFeedback();
  const put = usePutResult();
  const onAlready = useCallback(
    (queued: QueuedTick, already: Completion) => {
      const board = queryClient.getQueryData<Board>(boardKey(queued.groupId));
      const group = queryClient.getQueryData<Group>(groupDataKey(queued.groupId));
      const title = board?.tasks.find((task) => task.id === queued.action.taskId)?.title ?? already.task_title;
      const name = group?.members.find((m) => m.user_id === already.done_by)?.display_name ?? null;
      toast(already.kind === 'skipped' ? t.tasks.alreadySkipped(title) : t.tasks.alreadyDone(title, name));
    },
    [queryClient, toast, t],
  );
  return useCallback(async () => {
    const groups = new Set<number>();
    const { failed } = await syncTicks(
      me.id,
      (queued, outcome) => {
        groups.add(queued.groupId);
        queryClient.setQueryData<Board>(boardKey(queued.groupId), (board) => (board ? applyOutcome(board, outcome) : board));
        if ('already' in outcome) onAlready(queued, outcome.already);
      },
      (gid, result, completionId) => put(gid, result, completionId),
    );
    for (const queued of failed) groups.add(queued.groupId);
    // What the server answered is on screen; the full board follows (someone else may have acted)
    for (const gid of groups) void queryClient.invalidateQueries({ queryKey: boardKey(gid) });
  }, [me.id, queryClient, put, onAlready]);
}

/** The person's waiting or refused ticks in one household. */
export function useTickQueue(gid: number): QueuedTick[] {
  const me = useSession();
  const all = useSyncExternalStore(subscribeTicks, allTicks, allTicks);
  return useMemo(() => all.filter((q) => q.userId === me.id && q.groupId === gid), [all, me.id, gid]);
}

/**
 * The lists and tasks of the household as the person sees them, on the household's day, with
 * what waits on this device applied, and the one way to tick a task off.
 */
export function useBoard() {
  const gid = useGroupId();
  const me = useSession();
  const group = useGroup();
  const sync = useTaskSync();
  const query = useQuery({
    queryKey: boardKey(gid),
    queryFn: () => apiFetch<Board>(`/v1/groups/${gid}/board`),
    enabled: isValidGroupId(gid),
    refetchInterval: POLL_MS,
  });
  const queue = useTickQueue(gid);
  const today = groupToday(group.data, query.data?.today ?? '');
  const active = useMemo(() => activeIds(group.data), [group.data]);
  // What the server last said; a board kept on the device may be from a version before pauses
  const server = useMemo(() => (query.data ? upgradeBoard(query.data) : undefined), [query.data]);
  // The household today: who is in it and who is away when
  const here = useMemo(() => presenceOf(today, active, server?.absences), [today, active, server?.absences]);
  const board: Board | undefined = useMemo(() => {
    if (!server) return undefined;
    const ticked = applyTicks(server, queue, here, me.id);
    return { ...ticked, today, tasks: ticked.tasks.map((task) => onDay(task, here)) };
  }, [server, queue, here, me.id, today]);

  const tick = useCallback(
    (task: Task, kind: TickAction['kind'], doneBy: number | null = null, on?: string): QueuedTick => {
      const queued = queueTick(me.id, gid, {
        kind,
        taskId: task.id,
        version: task.version,
        occurrence: task.due_on,
        on: on ?? today,
        doneBy,
      });
      void sync();
      return queued;
    },
    [me.id, gid, today, sync],
  );

  // Ticks the server has not answered yet: the task is still at the version they were made on
  const pending = useMemo(
    () =>
      queue.filter((q) => !q.error && query.data?.tasks.some((task) => task.id === q.action.taskId && task.version === q.action.version)),
    [queue, query.data],
  );

  return {
    query,
    board,
    today,
    active,
    here,
    members: group.data?.members ?? [],
    tick,
    sync,
    pending,
    waiting: queue.filter((q) => !q.error).length,
    refused: queue.filter((q) => q.error),
  };
}
