import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AmountField } from '../components/AmountField';
import { Conflict } from '../components/Conflict';
import { DateField } from '../components/DateField';
import { queryState } from '../components/queryState';
import { useFeedback } from '../components/feedback-context';
import { refreshGroup, useGroup } from '../hooks/useGroupData';
import { useOnline } from '../hooks/useOnline';
import type { useOpened } from '../hooks/useOpened';
import { usePeople } from '../hooks/usePeople';
import { useSession } from '../hooks/useSession';
import { useI18n } from '../i18n';
import { apiFetch, errorText } from '../lib/api';
import { todayIn } from '../lib/dates';
import { newKey } from '../lib/ids';
import { readAmount, writeAmount } from '../lib/money';
import { decimalsOf } from '../lib/split';
import type { Entry, Group, PaymentWrite } from '../lib/types';

/** Someone paid someone back; from the balances with who, whom and how much (`?from=&to=&amount=`). */
export function PaymentPage() {
  const group = useGroup();
  return queryState([group], !!group.data) ?? <PaymentForm group={group.data!} />;
}

interface PaymentFormProps {
  group: Group;
  /** The payment to change; without it a new one */
  entry?: Entry;
  reload?: () => void;
  outdated?: ReturnType<typeof useOpened>['outdated'];
}

export function PaymentForm({ group, entry, reload, outdated }: PaymentFormProps) {
  const { t, lang } = useI18n();
  const w = t.payment;
  const me = useSession();
  const people = usePeople();
  const online = useOnline();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useFeedback();
  const [params] = useSearchParams();
  const decimals = decimalsOf(group.currency);

  const asked = (name: string) => people.all.find((m) => String(m.user_id) === params.get(name))?.user_id;
  const [from, setFrom] = useState(entry?.payers[0].user_id ?? asked('from') ?? me.id);
  const [to, setTo] = useState(entry?.shares[0].user_id ?? asked('to') ?? people.all.find((m) => m.active && m.user_id !== from)?.user_id ?? me.id);
  const [amount, setAmount] = useState(() => {
    const cents = entry?.total_cents ?? Number(params.get('amount'));
    return Number.isInteger(cents) && cents > 0 ? writeAmount(cents, lang, decimals) : '';
  });
  const [date, setDate] = useState(entry?.date ?? todayIn(group.effective_timezone));
  const [note, setNote] = useState(entry?.note ?? '');
  const [tried, setTried] = useState(false);
  const [key] = useState(newKey);

  const save = useMutation({
    mutationFn: (body: PaymentWrite) =>
      entry
        ? apiFetch<Entry>(`/v1/groups/${group.id}/payments/${entry.id}`, { method: 'PUT', body: JSON.stringify({ ...body, version: entry.version }) })
        : apiFetch<Entry>(`/v1/groups/${group.id}/payments`, { method: 'POST', body: JSON.stringify(body), headers: { 'Idempotency-Key': key } }),
    onSuccess: () => refreshGroup(queryClient, group.id),
  });
  const conflict = outdated?.(save) ?? false;
  const cents = readAmount(amount, decimals);
  const missing = !cents ? t.form.problems.amount : null;
  const same = from === to;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (missing) document.getElementById('field-amount')?.focus();
    if (missing || same || save.isPending || conflict) return;
    save.mutate({ date, from_user_id: from, to_user_id: to, amount_cents: cents!, note: note.trim() || null }, {
      onSuccess: () => {
        toast(entry ? t.common.saved : w.saved);
        void navigate(entry ? `/g/${group.id}/entries/${entry.id}` : `/g/${group.id}/balances`, { replace: true, viewTransition: true });
      },
    });
  };

  const choice = (label: string, value: number, choose: (id: number) => void) => (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => choose(Number(e.target.value))}>
        {people.all.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}{m.active ? '' : t.form.gone}</option>)}
      </select>
    </label>
  );

  return (
    <>
      <h1>{entry ? w.editTitle : w.title}</h1>
      {!entry && <p>{w.intro}</p>}
      <form className="form expense-form" onSubmit={submit} noValidate>
        {choice(w.from, from, (id) => { setFrom(id); if (id === to) setTo(from); })}
        {choice(w.to, to, (id) => { setTo(id); if (id === from) setFrom(to); })}
        {tried && same && <p className="error m-0" role="alert">{w.samePerson}</p>}
        <AmountField id="field-amount" label={t.form.amount} value={amount} onChange={setAmount} currency={group.currency} error={tried ? missing : null} />
        <DateField value={date} zone={group.effective_timezone} onChange={setDate} />
        <label className="field">
          <span>{w.note}</span>
          <textarea value={note} rows={2} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        </label>
        {conflict && reload ? <Conflict onReload={reload} /> : save.isError && <p className="error m-0" role="alert">{errorText(save.error)}</p>}
        {!online && <p className="hint m-0">{t.offline.needsConnection}</p>}
        <button type="submit" className="button primary wide" disabled={save.isPending || !online || conflict}>{t.common.save}</button>
      </form>
    </>
  );
}
