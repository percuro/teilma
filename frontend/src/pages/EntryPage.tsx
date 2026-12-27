import type { ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Avatar } from '../components/Avatar';
import { Effect } from '../components/Effect';
import { HistoryList } from '../components/HistoryList';
import { Mat } from '../components/Mat';
import { queryState } from '../components/queryState';
import { ReceiptSection } from '../components/ReceiptSection';
import { SettingGroup } from '../components/SettingRow';
import { useFeedback } from '../components/feedback-context';
import { useFormat } from '../hooks/useFormat';
import { useEntry, useGroup, useGroupMutation } from '../hooks/useGroupData';
import { usePeople } from '../hooks/usePeople';
import { useRestore } from '../hooks/useRestore';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { ApiError, errorText } from '../lib/api';
import { effectOn, isInvolved } from '../lib/expense';
import type { Entry, Group } from '../lib/types';

/** One expense or payment: what it means for whoever looks, how it is split, and what happened to it. */
export function EntryPage() {
  const t = useT();
  const group = useGroup();
  const entry = useEntry(Number(useParams().entryId));
  if (entry.error instanceof ApiError && entry.error.status === 404) return <p className="empty">{t.entry.gone}</p>;
  return queryState([group, entry], !!group.data && !!entry.data) ?? <View group={group.data!} entry={entry.data!} />;
}

function View({ group, entry }: { group: Group; entry: Entry }) {
  const t = useT();
  const e = t.entry;
  const f = useFormat();
  const me = useSession();
  const people = usePeople();
  const payment = entry.kind === 'payment';
  const total = f.money(entry.total_cents, group.currency);
  const title = payment
    ? t.expenses.fromTo(people.fullName(entry.payers[0].user_id), people.fullName(entry.shares[0].user_id))
    : entry.title;
  const parts = entry.shares.map((share) => [share.user_id, share.total_cents] as const);
  return (
    <>
      <h1>{title}</h1>
      {entry.deleted_at && <Deleted entry={entry} />}
      <section className="card feature stand">
        <div className={payment ? undefined : 'beside'}>
          {!payment && (
            <Mat
              parts={parts} me={me.id} name={people.fullName}
              caption={parts.map(([id, cents]) => `${people.name(id)}: ${f.money(cents, group.currency)}`).join(', ')}
            />
          )}
          <div>
            <p className="fig"><b>{total}</b></p>
            <p className="sub">{f.date(entry.date)} · {payment ? t.expenses.payment : t.categories[entry.category as keyof typeof t.categories]}</p>
            {!payment && (isInvolved(entry, me.id)
              ? <Effect cents={effectOn(entry, me.id)} currency={group.currency} />
              : <p className="sub">{t.expenses.notInvolved}</p>)}
          </div>
        </div>
      </section>
      {!entry.deleted_at && <Actions entry={entry} group={group} />}
      {!payment && <Split entry={entry} group={group} />}
      <Particulars entry={entry} group={group} />
      {(!payment || entry.receipts.length > 0) && (
        <ReceiptSection entryId={entry.id} receipts={entry.receipts} pending={[]} onPendingChange={() => {}} canChange={!entry.deleted_at} />
      )}
      <section aria-labelledby="entry-history">
        <h2 className="label" id="entry-history">{e.history}</h2>
        <HistoryList entry={entry.id} />
      </section>
    </>
  );
}

function Deleted({ entry }: { entry: Entry }) {
  const e = useT().entry;
  const f = useFormat();
  const people = usePeople();
  const me = useSession();
  const { restore, isPending } = useRestore();
  const when = f.moment(entry.deleted_at!);
  return (
    <div className="notice">
      <p className="m-0">{entry.deleted_by === me.id ? e.deletedByYou(when) : e.deletedBy(people.fullName(entry.deleted_by ?? 0), when)}</p>
      <button type="button" className="button" onClick={() => restore(entry.id)} disabled={isPending}>{e.restore}</button>
    </div>
  );
}

/** Everyone who paid or has a share: what they paid stands under the name, their share at the end. */
function Split({ entry, group }: { entry: Entry; group: Group }) {
  const e = useT().entry;
  const f = useFormat();
  const me = useSession();
  const people = usePeople();
  const paid = new Map(entry.payers.map((payer) => [payer.user_id, payer.total_cents]));
  const shares = new Map(entry.shares.map((share) => [share.user_id, share.total_cents]));
  const everyone = people.all.map((member) => member.user_id).filter((id) => paid.has(id) || shares.has(id));
  return (
    <SettingGroup title={e.split}>
      {everyone.map((id) => {
        const amount = paid.get(id);
        const says = amount === undefined ? null : (id === me.id ? e.youPaid : e.paid)(f.money(amount, group.currency));
        return (
          <li key={id}>
            <div className="row">
              <span className="row-icon"><Avatar member={people.member(id)} me={id === me.id} /></span>
              <span className="main">
                <span className="title">{people.name(id)}</span>
                {says && <span className="meta">{says}</span>}
              </span>
              <span className="effect"><span className="word">{e.share}</span> <b>{f.money(shares.get(id) ?? 0, group.currency)}</b></span>
            </div>
          </li>
        );
      })}
    </SettingGroup>
  );
}

function Particulars({ entry, group }: { entry: Entry; group: Group }) {
  const t = useT();
  const e = t.entry;
  const f = useFormat();
  const people = usePeople();
  const line = (label: string, value: ReactNode) => <div><dt>{label}</dt><dd>{value}</dd></div>;
  const source = entry.rate_source === 'ecb' ? e.rateSources.ecb(f.date(entry.rate_date)) : entry.rate_source !== 'none' && e.rateSources[entry.rate_source];
  return (
    <section aria-labelledby="entry-details">
      <h2 className="label" id="entry-details">{e.details}</h2>
      <dl className="particulars">
        {entry.note && line(e.note, <span className="written">{entry.note}</span>)}
        {entry.currency !== group.currency && line(e.amount, f.money(entry.amount_cents, entry.currency))}
        {entry.rate && line(e.rate, <>{f.number(Number(entry.rate))} ({source})</>)}
        {entry.kind === 'expense' && line(t.history.fields.method, t.form.methods[entry.method])}
        {entry.recurring_id && line(e.recurring, <Link to={`/g/${group.id}/recurring/${entry.recurring_id}`} viewTransition>{e.recurringText}</Link>)}
        {entry.source && line(e.source, entry.source)}
        {line(e.enteredBy, e.by(people.name(entry.created_by), f.moment(entry.created_at)))}
      </dl>
    </section>
  );
}

function Actions({ entry, group }: { entry: Entry; group: Group }) {
  const { entry: e, common } = useT();
  const navigate = useNavigate();
  const { confirm, toast } = useFeedback();
  const { restore } = useRestore();
  const remove = useGroupMutation<void>('DELETE', () => `/entries/${entry.id}`);
  const ask = async () => {
    const question = entry.kind === 'payment' ? e.confirmDeletePayment : e.confirmDelete(entry.title);
    if (!(await confirm(question, { confirmLabel: e.delete, danger: true }))) return;
    try {
      await remove.mutateAsync();
    } catch (error) {
      toast(errorText(error));
      return;
    }
    toast(common.deleted, [{ label: e.undo, onClick: () => restore(entry.id) }]);
    void navigate(`/g/${group.id}`, { replace: true, viewTransition: true });
  };
  return (
    <div className="button-row">
      <Link className="button" to={`/g/${group.id}/entries/${entry.id}/edit`} viewTransition>{e.edit}</Link>
      <button type="button" className="button danger" onClick={() => void ask()} disabled={remove.isPending}>{e.delete}</button>
    </div>
  );
}
