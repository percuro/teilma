import { useMutation } from '@tanstack/react-query';
import { useFeedback } from '../components/feedback-context';
import { useT } from '../i18n';
import { apiFetch } from '../lib/api';
import { addDays, addMonths } from '../lib/dates';
import type { Task, TaskResult } from '../lib/types';
import { usePutResult } from './useBoard';
import { useFormat } from './useFormat';
import { useGroupId } from './useGroupData';

/** The pauses offered with one tap: the day the task goes on. */
export function pauseDays(today: string): { key: 'week' | 'twoWeeks' | 'month'; day: string }[] {
  return [
    { key: 'week', day: addDays(today, 7) },
    { key: 'twoWeeks', day: addDays(today, 14) },
    { key: 'month', day: addMonths(today, 1) },
  ];
}

/**
 * Pause a task until a day, or end its pause (null). The server keeps the dates of the task as
 * they are; the board follows and a toast says the day.
 */
export function usePause(task: Task, onDone?: () => void) {
  const t = useT();
  const gid = useGroupId();
  const format = useFormat();
  const { toast } = useFeedback();
  const put = usePutResult();
  return useMutation({
    mutationFn: (resumeOn: string | null) =>
      apiFetch<TaskResult>(`/v1/groups/${gid}/tasks/${task.id}/pause`, {
        method: 'POST',
        body: JSON.stringify({ version: task.version, resume_on: resumeOn }),
      }),
    onSuccess: (result, resumeOn) => {
      put(gid, result);
      toast(resumeOn ? t.task.pausedUntil(format.short(resumeOn)) : t.task.resumed);
      onDone?.();
    },
  });
}
