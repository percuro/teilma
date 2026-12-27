import { useMutation } from '@tanstack/react-query';
import { useFeedback } from '../components/feedback-context';
import { useT } from '../i18n';
import { apiFetch } from '../lib/api';
import { addDays, weekdayIndex } from '../lib/dates';
import type { Task, TaskResult } from '../lib/types';
import { usePutResult } from './useBoard';
import { useFormat } from './useFormat';
import { useGroupId } from './useGroupData';

/** The next Saturday after today (a week on, if today is one). */
export const nextSaturday = (today: string) => addDays(today, ((5 - weekdayIndex(today) + 7) % 7) || 7);

/** The days offered with one tap; on a Friday "tomorrow" is the Saturday, and it is offered once. */
export function postponeDays(today: string): { key: 'tomorrow' | 'inThreeDays' | 'saturday'; day: string }[] {
  const all = [
    { key: 'tomorrow' as const, day: addDays(today, 1) },
    { key: 'inThreeDays' as const, day: addDays(today, 3) },
    { key: 'saturday' as const, day: nextSaturday(today) },
  ];
  return all.filter((choice, index) => all.findIndex((other) => other.day === choice.day) === index);
}

/** Show a task on another day, this once; the board follows and a toast says which day. */
export function usePostpone(task: Task, today: string, onDone?: () => void) {
  const t = useT();
  const gid = useGroupId();
  const format = useFormat();
  const { toast } = useFeedback();
  const put = usePutResult();
  return useMutation({
    mutationFn: (day: string) =>
      apiFetch<TaskResult>(`/v1/groups/${gid}/tasks/${task.id}/postpone`, {
        method: 'POST',
        body: JSON.stringify({ version: task.version, due_on: day }),
      }),
    onSuccess: (result) => {
      put(gid, result);
      toast(t.task.postponed(format.short(result.task.due_on ?? today)));
      onDone?.();
    },
  });
}
