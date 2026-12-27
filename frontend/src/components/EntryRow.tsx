import { Link } from 'react-router-dom';
import { effectOn, isInvolved } from '../lib/expense';
import type { Entry } from '../lib/types';
import { useFormat } from '../hooks/useFormat';
import { useGroupId } from '../hooks/useGroupData';
import type { People } from '../hooks/usePeople';
import { useT } from '../i18n';
import { CategoryIcon, PaymentIcon } from './CategoryIcon';
import { Effect } from './Effect';
import { ReceiptIcon } from './Icons';
import { ShareRing } from './Mat';

interface EntryRowProps {
  entry: Entry;
  currency: string;
  me: number;
  people: People;
}

/** An expense or a payment in the list: what it was, who paid, and what it means for whoever looks. */
export function EntryRow({ entry, currency, me, people }: EntryRowProps) {
  const e = useT().expenses;
  const f = useFormat();
  const gid = useGroupId();
  const payment = entry.kind === 'payment';
  const [payer] = entry.payers;
  const mine = entry.shares.find((share) => share.user_id === me)?.total_cents ?? 0;
  const amount = f.money(entry.amount_cents, entry.currency);
  const paid = entry.payers.length > 1
    ? e.paidBySeveral(entry.payers.length, amount)
    : payer.user_id === me ? e.paidByYou(amount) : e.paidBy(people.fullName(payer.user_id), amount);
  return (
    <li>
      <Link className="row" to={`/g/${gid}/entries/${entry.id}`} viewTransition>
        {payment
          ? <span className="row-icon"><PaymentIcon /></span>
          : <ShareRing share={mine / entry.total_cents}><CategoryIcon category={entry.category} /></ShareRing>}
        <span className="main">
          <span className="title">{payment ? e.fromTo(people.fullName(payer.user_id), people.fullName(entry.shares[0].user_id)) : entry.title}</span>
          <span className="meta">
            {f.short(entry.date)} · {payment ? e.payment : paid}
            {entry.receipts.length > 0 && <span className="receipt-mark" title={e.withReceipt}><ReceiptIcon /><span className="sr-only">{e.withReceipt}</span></span>}
          </span>
        </span>
        {payment
          ? <span className="effect"><span className="word">{payer.user_id === me ? e.youSent : mine > 0 ? e.youReceived : ''}</span> <b>{amount}</b></span>
          : isInvolved(entry, me)
            ? <Effect cents={effectOn(entry, me)} currency={currency} />
            : <span className="effect"><span className="word">{e.notInvolved}</span></span>}
      </Link>
    </li>
  );
}
