import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useFormat } from '../hooks/useFormat';
import { useAudit, useGroup } from '../hooks/useGroupData';
import { usePeople } from '../hooks/usePeople';
import { useT } from '../i18n';
import { tell } from '../lib/history';
import type { AuditEntry } from '../lib/types';
import { queryState } from './queryState';

interface HistoryListProps {
  /** Only what happened to this entry */
  entry?: number;
  /** What can be done about it, e.g. bringing back something deleted */
  action?: (audit: AuditEntry) => ReactNode;
}

/** Who did what and when, newest first; a change says what stood there before. */
export function HistoryList({ entry, action }: HistoryListProps) {
  const t = useT();
  const h = t.history;
  const f = useFormat();
  const people = usePeople();
  const group = useGroup().data;
  const audit = useAudit(entry);
  const waiting = queryState([audit], !!audit.data && !!group);
  if (waiting) return waiting;
  const items = audit.data!.pages.flatMap((page) => page.items);
  if (items.length === 0) return <p className="empty">{h.empty}</p>;
  return (
    <>
      <ol className="history">
        {items.map((item) => {
          const told = tell(item, { t, f, currency: group!.currency, name: people.fullName });
          const who = told.automatic ? h.automatic : people.name(item.user_id);
          return (
            <li key={item.id}>
              <p className="what">
                {told.entryId !== null && entry === undefined
                  ? <Link to={`/g/${group!.id}/entries/${told.entryId}`} viewTransition>{told.what}</Link>
                  : told.what}
              </p>
              <p className="who">{[who, told.source && h.via(told.source), f.moment(item.created_at)].filter(Boolean).join(' · ')}</p>
              {told.changes.length > 0 && (
                <dl className="particulars">
                  {told.changes.map((change) => (
                    <div key={change.label}><dt>{change.label}</dt><dd>{h.changed(change.from, change.to)}</dd></div>
                  ))}
                </dl>
              )}
              {action?.(item)}
            </li>
          );
        })}
      </ol>
      {audit.hasNextPage && (
        <button type="button" className="button wide" onClick={() => void audit.fetchNextPage()} disabled={audit.isFetchingNextPage}>{h.more}</button>
      )}
    </>
  );
}
