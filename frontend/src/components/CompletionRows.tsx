import { useBoard } from '../hooks/useBoard';
import { useFormat } from '../hooks/useFormat';
import { useMemberNames } from '../hooks/useGroupData';
import { useT } from '../i18n';
import { daysBetween } from '../lib/dates';
import type { Completion } from '../lib/types';

/** Entries of the log: what, for whom, on which day, and who tapped if that was someone else. */
export function CompletionRows({ completions, withTitle = true }: { completions: Completion[]; withTitle?: boolean }) {
  const t = useT();
  const d = t.distribution;
  const format = useFormat();
  const name = useMemberNames();
  const { today } = useBoard();
  const when = (day: string) => {
    const ago = today ? daysBetween(day, today) : -1;
    return ago === 0 ? d.today : ago === 1 ? d.yesterday : format.short(day);
  };
  return (
    <ul className="list card">
      {completions.map((c) => {
        const parts =
          c.kind === 'skipped'
            ? [d.skipped, when(c.done_on)]
            : [name(c.done_by), when(c.done_on), ...(c.recorded_by !== null && c.recorded_by !== c.done_by ? [d.recordedBy(name(c.recorded_by))] : [])];
        return (
          <li key={c.id} className="row">
            <div className="main">
              {withTitle && <div className="title">{c.task_title}</div>}
              <div className="meta">{parts.join(' · ')}</div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
