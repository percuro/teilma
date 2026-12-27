import type { useTicking } from '../hooks/useTicking';
import { useGroupId, useMemberNames } from '../hooks/useGroupData';
import { useT } from '../i18n';
import type { DoneEntry } from '../lib/done-today';
import { CheckIcon, SkipIcon, UndoIcon } from './Icons';

/** What was ticked off today, so that a tap by mistake can be found and taken back all day. */
export function DoneToday({ entries, ticking }: { entries: DoneEntry[]; ticking: ReturnType<typeof useTicking> }) {
  const t = useT();
  const gid = useGroupId();
  const name = useMemberNames();
  if (entries.length === 0) return null;
  const said = (entry: DoneEntry) => {
    if (entry.queuedId) return t.today.waiting;
    if (entry.kind === 'skipped') return t.distribution.skipped;
    const by = entry.recordedBy !== null && entry.recordedBy !== entry.doneBy ? [t.distribution.recordedBy(name(entry.recordedBy))] : [];
    return [name(entry.doneBy), ...by].join(' · ');
  };
  const takeBack = (entry: DoneEntry) => {
    if (entry.queuedId) ticking.undo(entry.queuedId, gid);
    else if (entry.completionId !== null) ticking.undoLogged(entry.completionId);
  };
  return (
    <section aria-labelledby="today-done">
      <h2 className="label mt-1" id="today-done">
        {t.today.doneToday} <span className="count">{entries.length}</span>
      </h2>
      <ul className="list card">
        {entries.map((entry) => (
          <li key={entry.key} className="task done">
            <span className={`done-mark${entry.kind === 'skipped' ? ' skipped' : ''}`} aria-hidden="true">
              {entry.kind === 'skipped' ? <SkipIcon /> : <CheckIcon />}
            </span>
            <span className="main">
              <span className="title">{entry.title}</span>
              <span className="meta">{said(entry)}</span>
            </span>
            {entry.latest && (
              <button type="button" className="icon-button" aria-label={t.today.takeBack(entry.title)} onClick={() => takeBack(entry)}>
                <UndoIcon />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
