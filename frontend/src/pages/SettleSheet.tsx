import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useFeedback } from '../components/feedback-context';
import { queryState } from '../components/queryState';
import { Sheet } from '../components/Sheet';
import { useFormat } from '../hooks/useFormat';
import { useGroup, useGroupId } from '../hooks/useGroupData';
import { usePayout } from '../hooks/usePayout';
import { usePeople } from '../hooks/usePeople';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { apiFetch } from '../lib/api';
import { writeAmount } from '../lib/money';
import { passOn } from '../lib/pass-on';
import { decimalsOf } from '../lib/split';
import type { PayTo, Transfer } from '../lib/types';

interface SettleSheetProps {
  transfer: Transfer;
  currency: string;
  onClose: () => void;
}

/** One of the payments that make even: how to send the money, and then writing down that it was sent. */
export function SettleSheet({ transfer, currency, onClose }: SettleSheetProps) {
  const t = useT();
  const s = t.settle;
  const f = useFormat();
  const me = useSession();
  const gid = useGroupId();
  const people = usePeople();
  const { from_user_id: from, to_user_id: to, amount_cents: cents } = transfer;
  const amount = f.money(cents, currency);
  const paying = from === me.id;
  const enter = `/g/${gid}/pay?from=${from}&to=${to}`;
  return (
    <Sheet name={paying ? s.title(people.fullName(to)) : s.titleOther(people.fullName(from), people.fullName(to))} title={amount} onClose={onClose}>
      {paying && (transfer.payout ? <HowToPay to={to} /> : <p>{s.noPayout(people.fullName(to))}</p>)}
      {to === me.id && <><Remind transfer={transfer} amount={amount} /><OwnPayout /></>}
      <section className="form">
        <p className="m-0">{paying ? s.afterwards : s.afterwardsOther}</p>
        <div className="button-row mt-0">
          <Link className="button primary" to={`${enter}&amount=${cents}`} replace>{(paying ? s.markPaid : s.markReceived)(amount)}</Link>
          <Link className="button" to={enter} replace>{s.otherAmount}</Link>
        </div>
      </section>
    </Sheet>
  );
}

/** A message to send on oneself: the app never asks anybody for money by itself. */
function Remind({ transfer, amount }: { transfer: Transfer; amount: string }) {
  const s = useT().settle;
  const { toast } = useFeedback();
  const people = usePeople();
  const group = useGroup().data;
  const from = people.member(transfer.from_user_id);
  if (!group || !from || from.deleted) return null;
  const words = s.reminder(from.display_name, group.name, amount);
  // Without an account there is nothing to open
  const text = from.placeholder || !from.active ? words : `${words} ${s.reminderLink} ${window.location.origin}/g/${group.id}/balances?open=${transfer.from_user_id}-${transfer.to_user_id}`;
  const remind = async () => {
    if ((await passOn(text)) === 'copied') toast(s.reminderCopied);
  };
  return <button type="button" className="button wide" onClick={() => void remind()}>{s.remind(from.display_name)}</button>;
}

/** Where the money goes: asked for only now, and kept nowhere on this device. */
function HowToPay({ to }: { to: number }) {
  const s = useT().settle;
  const f = useFormat();
  const gid = useGroupId();
  const people = usePeople();
  const query = useQuery({
    queryKey: ['payout-of', gid, to],
    queryFn: () => apiFetch<PayTo>(`/v1/groups/${gid}/payout/${to}`),
    staleTime: 0,
    gcTime: 0,
  });
  const waiting = queryState([query], !!query.data);
  if (waiting) return waiting;
  const pay = query.data!;
  const amount = f.money(pay.amount_cents, pay.currency);
  // The amount is part of the link unless PayPal does not know the currency
  const complete = pay.paypal_url !== null && new URL(pay.paypal_url).pathname.split('/').length > 2;
  return (
    <>
      {pay.girocode && (
        <figure className="girocode">
          <figcaption>{s.scan}</figcaption>
          <svg viewBox={`-4 -4 ${pay.girocode.size + 8} ${pay.girocode.size + 8}`} role="img" aria-label={s.scanAlt(amount, people.fullName(to))} shapeRendering="crispEdges">
            <rect x="-4" y="-4" width="100%" height="100%" fill="#fff" />
            <path d={pay.girocode.path} fill="#000" />
          </svg>
        </figure>
      )}
      {pay.iban && (
        <section className="to-copy">
          {pay.girocode && <p className="hint m-0">{s.sameDevice}</p>}
          <dl>
            <CopyLine label={s.iban} shown={pay.iban.replace(/(.{4})(?=.)/g, '$1 ')} value={pay.iban} />
            {pay.holder && <CopyLine label={s.holder} value={pay.holder} />}
            <CopyLine label={s.amount} shown={amount} value={writeAmount(pay.amount_cents, f.lang, decimalsOf(pay.currency))} />
            <CopyLine label={s.reference} value={pay.reference} />
          </dl>
          <p className="hint m-0">{s.changed(f.date(pay.updated_at))}</p>
        </section>
      )}
      {pay.paypal_url && (
        <p className="m-0">
          <a className="button wide" href={pay.paypal_url} target="_blank" rel="noopener noreferrer">{s.paypal}</a>
          {!complete && <span className="hint">{s.paypalAmount(amount)}</span>}
        </p>
      )}
    </>
  );
}

/** One of the details, with a button that takes it to the banking app. */
function CopyLine({ label, value, shown = value }: { label: string; value: string; shown?: string }) {
  const { settle: s, common } = useT();
  const [done, setDone] = useState(false);
  const take = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
    } catch {
      // Not allowed: the text can still be selected
    }
  };
  return (
    <div>
      <dt>{label}</dt>
      <dd>{shown}</dd>
      <button type="button" className="button small" onClick={() => void take()} aria-label={s.copyOf(label)}>{done ? common.copied : common.copy}</button>
    </div>
  );
}

/** Whoever is owed money makes it easier for the others by saying where it should go. */
function OwnPayout() {
  const s = useT().settle;
  const own = usePayout().data;
  if (!own || own.iban || own.paypal) return null;
  return <p>{s.ownPayout} <Link to="/profile?open=payout">{s.toPayout}</Link></p>;
}
