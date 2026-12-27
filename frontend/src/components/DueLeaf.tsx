import { useFormat } from '../hooks/useFormat';
import { useT } from '../i18n';
import type { Task } from '../lib/types';

/**
 * The signature of the app: a calendar leaf with the date that is due. The band carries the
 * weekday, the day of the month sits below; overdue folds a corner down, and the row says since
 * when in words, so colour never carries it alone.
 */
export function DueLeaf({ task }: { task: Pick<Task, 'due_on' | 'status'> }) {
  const t = useT();
  const format = useFormat();
  // Paused looks like later: the date it goes on to, without the weight of something due
  const state = task.status === 'soon' ? '' : task.status === 'closed' || task.status === 'paused' ? 'later' : task.status;
  if (!task.due_on) {
    return (
      <span className="leaf someday" role="img" aria-label={t.tasks.noDate}>
        <span className="wd">&nbsp;</span>
        <span className="d">–</span>
      </span>
    );
  }
  return (
    <span className={`leaf ${state}`.trim()} role="img" aria-label={t.tasks.due(format.long(task.due_on))}>
      <span className="wd">{format.weekday(task.due_on)}</span>
      <span className="d">{Number(task.due_on.slice(8, 10))}</span>
    </span>
  );
}
