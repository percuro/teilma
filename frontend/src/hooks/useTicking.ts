import { useCallback, useState } from 'react';
import { useFeedback } from '../components/feedback-context';
import { useT } from '../i18n';
import { apiFetch, errorText } from '../lib/api';
import { creditFor } from '../lib/tasks';
import { takeBack, undoCompletion } from '../lib/task-outbox';
import type { Task, TaskResult } from '../lib/types';
import { usePutResult, type useBoard } from './useBoard';
import { useGroupId } from './useGroupData';
import { useSession } from './useSession';

/** Asked for whom a tick counts: before ticking (``queuedId`` absent) or to change a tick just made. */
export interface CreditQuestion {
  task: Task;
  queuedId?: string;
}

/**
 * Ticking off with its feedback: "Done · Undo", and for someone else "Done for Lena · Change ·
 * Undo". Undo takes a waiting tick out of the queue, or undoes it on the server.
 */
export function useTicking(b: ReturnType<typeof useBoard>) {
  const t = useT();
  const me = useSession();
  const { toast } = useFeedback();
  const put = usePutResult();
  const [question, setQuestion] = useState<CreditQuestion | null>(null);
  const gid = useGroupId();
  const name = useCallback((id: number) => b.members.find((m) => m.user_id === id)?.display_name ?? '?', [b.members]);

  /** Take a tick back; the task as it is afterwards (null: it was still waiting here). */
  const takeBackTick = useCallback(
    async (queuedId: string, groupId: number): Promise<Task | null> => {
      const back = takeBack(queuedId);
      if (!('completionId' in back)) return null;
      const result = await undoCompletion(groupId, back.completionId);
      put(groupId, result, back.completionId);
      return result.task;
    },
    [put],
  );

  const undo = useCallback(
    (queuedId: string, groupId: number) => {
      takeBackTick(queuedId, groupId).then(
        () => toast(t.tasks.undone),
        (error: unknown) => toast(errorText(error)),
      );
    },
    [takeBackTick, toast, t],
  );

  /** Take back an entry of the log (from "done today"); only the latest entry of a task can be. */
  const undoLogged = useCallback(
    (completionId: number) => {
      undoCompletion(gid, completionId).then(
        (result) => {
          put(gid, result, completionId);
          toast(t.tasks.undone);
        },
        (error: unknown) => toast(errorText(error)),
      );
    },
    [gid, put, toast, t],
  );

  const done = useCallback(
    (task: Task, doneBy: number | null = null, on?: string) => {
      const queued = b.tick(task, 'done', doneBy, on);
      const credited = doneBy ?? creditFor(task, b.here, me.id);
      const undoAction = { label: t.tasks.undo, onClick: () => undo(queued.id, queued.groupId) };
      if (credited === me.id) {
        toast(t.tasks.done, [undoAction]);
      } else {
        const change = { label: t.tasks.change, onClick: () => setQuestion({ task, queuedId: queued.id }) };
        toast(t.tasks.doneFor(name(credited)), [change, undoAction]);
      }
    },
    [b, me.id, t, toast, undo, name],
  );

  const skip = useCallback(
    (task: Task) => {
      const queued = b.tick(task, 'skip');
      toast(t.tasks.skipped, [{ label: t.tasks.undo, onClick: () => undo(queued.id, queued.groupId) }]);
    },
    [b, t, toast, undo],
  );

  const reopen = useCallback(
    (task: Task) => {
      apiFetch<TaskResult>(`/v1/groups/${gid}/tasks/${task.id}/reopen`, {
        method: 'POST',
        body: JSON.stringify({ version: task.version }),
      }).then(
        (result) => {
          put(gid, result);
          toast(t.tasks.reopened);
        },
        (error: unknown) => toast(errorText(error)),
      );
    },
    [gid, put, toast, t],
  );

  /** The round button: ticks off, or opens a one-off task that is done again. */
  const toggle = useCallback(
    (task: Task) => (task.status === 'closed' ? reopen(task) : done(task)),
    [reopen, done],
  );

  /** The answer to the question for whom it counts. */
  const credit = useCallback(
    (answer: CreditQuestion, userId: number) => {
      setQuestion(null);
      if (!answer.queuedId) {
        done(answer.task, userId);
        return;
      }
      takeBackTick(answer.queuedId, gid).then(
        (now) => done(now ?? answer.task, userId),
        (error: unknown) => toast(errorText(error)),
      );
    },
    [gid, done, takeBackTick, toast],
  );

  return { done, skip, toggle, undo, undoLogged, question, ask: setQuestion, credit, close: () => setQuestion(null) };
}
