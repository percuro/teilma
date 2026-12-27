import { Link } from 'react-router-dom';
import { CategoryIcon } from '../components/CategoryIcon';
import { ChevronRightIcon } from '../components/Icons';
import { queryState } from '../components/queryState';
import { useFormat } from '../hooks/useFormat';
import { useGroupId, useRecurring } from '../hooks/useGroupData';
import { useT } from '../i18n';
import type { Recurring } from '../lib/types';

/** What is entered by itself: rent, internet, streaming. */
export function RecurringPage() {
  const r = useT().recurring;
  const gid = useGroupId();
  const recurring = useRecurring();
  return (
    <>
      <h1>{r.title}</h1>
      <p>{r.intro}</p>
      {queryState([recurring], !!recurring.data) ?? (
        <>
          {recurring.data!.length === 0
            ? <p className="empty">{r.none}</p>
            : <ul className="group">{recurring.data!.map((item) => <Row key={item.id} item={item} />)}</ul>}
          <Link className="button primary wide" to={`/g/${gid}/recurring/new`} viewTransition>{r.add}</Link>
        </>
      )}
    </>
  );
}

function Row({ item }: { item: Recurring }) {
  const r = useT().recurring;
  const f = useFormat();
  const gid = useGroupId();
  const when = item.paused_at ? null : item.next_on ? r.next(f.date(item.next_on)) : r.over;
  return (
    <li>
      <Link className="row" to={`/g/${gid}/recurring/${item.id}`} viewTransition>
        <span className="row-icon"><CategoryIcon category={item.expense.category} /></span>
        <span className="main">
          <span className="title">{item.expense.title}</span>
          <span className="meta">{[r.rhythm[item.unit](item.every), when].filter(Boolean).join(' · ')}</span>
        </span>
        {item.paused_at && <span className="badge warn">{r.pausedBadge}</span>}
        <span className="effect"><b>{f.money(item.expense.amount_cents, item.expense.currency)}</b></span>
        <ChevronRightIcon />
      </Link>
    </li>
  );
}
