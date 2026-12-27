import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Avatar } from '../components/Avatar';
import { Effect } from '../components/Effect';
import { ChevronRightIcon, UsersIcon } from '../components/Icons';
import { queryState } from '../components/queryState';
import { SettingGroup, SettingRow } from '../components/SettingRow';
import { Sheet } from '../components/Sheet';
import { useFormat } from '../hooks/useFormat';
import { useOverview } from '../hooks/useGroupData';
import { ME_KEY } from '../hooks/useMe';
import { useOpenSheet } from '../hooks/useOpenSheet';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { apiFetch, errorText } from '../lib/api';
import { GROUP_CURRENCIES } from '../lib/split';
import type { Group, Overview } from '../lib/types';

/** What the person gets and owes over all groups, and the way into each of them. */
export function StartPage() {
  const t = useT();
  const s = t.start;
  const { groups } = useSession();
  const [open, show] = useOpenSheet();
  const overview = useOverview();
  if (groups.length === 0) return <FirstGroup />;
  const waiting = queryState([overview], !!overview.data);
  return (
    <>
      <h1>{s.title}</h1>
      {waiting ?? (
        <>
          <Total totals={overview.data!.totals} />
          {groups.length === 1
            ? <Link className="button primary wide" to={`/g/${groups[0].id}/new`} viewTransition>{t.expenses.add}</Link>
            : <button type="button" className="button primary wide" onClick={() => show('add')}>{t.expenses.add}</button>}
          <SettingGroup title={s.groups} action={<button type="button" className="button quiet small" onClick={() => show('group')}>{s.newGroup}</button>}>
            {overview.data!.groups.map((group) => (
              <li key={group.id}>
                <Link className="row" to={`/g/${group.id}`} viewTransition>
                  <span className="row-icon"><UsersIcon /></span>
                  <span className="main"><span className="title">{group.name}</span></span>
                  <Effect cents={group.my_balance_cents} currency={group.currency} />
                  <ChevronRightIcon />
                </Link>
              </li>
            ))}
          </SettingGroup>
          <WithWhom {...overview.data!} />
        </>
      )}
      {open === 'group' && <Sheet name={s.newGroup} title={s.newGroupTitle} fields onClose={() => show(null)}><CreateGroup /></Sheet>}
      {open === 'add' && (
        <Sheet name={t.expenses.add} title={s.whichGroup} onClose={() => show(null)}>
          <ul className="group">
            {groups.map((group) => <SettingRow key={group.id} icon={<UsersIcon />} title={group.name} to={`/g/${group.id}/new`} />)}
          </ul>
        </Sheet>
      )}
    </>
  );
}

/** The one highlighted card: a line for each direction and currency, never added up across currencies. */
function Total({ totals }: { totals: Overview['totals'] }) {
  const s = useT().start;
  const f = useFormat();
  const lines = totals.flatMap((total) => [
    ...(total.owed_to_me_cents > 0 ? [{ key: `+${total.currency}`, word: s.getsBack, amount: f.money(total.owed_to_me_cents, total.currency) }] : []),
    ...(total.i_owe_cents > 0 ? [{ key: `-${total.currency}`, word: s.owes, amount: f.money(total.i_owe_cents, total.currency) }] : []),
  ]);
  return (
    <section className="card feature stand" aria-label={s.balance}>
      {lines.length === 0 ? (
        <>
          <p className="fig"><b>{s.even}</b></p>
          <p className="sub">{s.evenText}</p>
        </>
      ) : (
        <dl className="sums">
          {lines.map((line) => <div key={line.key}><dt>{line.word}</dt><dd className="fig"><b>{line.amount}</b></dd></div>)}
        </dl>
      )}
    </section>
  );
}

/** Tells apart whoever has the same name, and leads to settling where there is one group to do it in. */
function WithWhom({ people, groups }: Overview) {
  const s = useT().start;
  if (people.length === 0) return null;
  return (
    <>
      <SettingGroup title={s.withWhom}>
        {people.map((person) => {
          const [first, ...more] = person.group_ids;
          const row = (
            <>
              <span className="row-icon"><Avatar member={{ display_name: person.display_name, placeholder: false }} /></span>
              <span className="main">
                <span className="title">{person.display_name}</span>
                <span className="meta">{groups.filter((group) => person.group_ids.includes(group.id)).map((group) => group.name).join(', ')}</span>
              </span>
              <Effect cents={person.cents} currency={person.currency} />
            </>
          );
          return (
            <li key={`${person.user_id}-${person.currency}`}>
              {more.length > 0
                ? <div className="row">{row}</div>
                : <Link className="row" to={`/g/${first}/balances`} viewTransition>{row}<ChevronRightIcon /></Link>}
            </li>
          );
        })}
      </SettingGroup>
      <p className="hint">{s.withWhomHint}</p>
    </>
  );
}

function FirstGroup() {
  const s = useT().start;
  return (
    <>
      <h1>{s.title}</h1>
      <p>{s.intro}</p>
      <section className="card" aria-labelledby="new-group">
        <h2 id="new-group" className="mt-0">{s.newGroup}</h2>
        <CreateGroup />
      </section>
    </>
  );
}

export function CreateGroup() {
  const t = useT();
  const f = useFormat();
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState(GROUP_CURRENCIES[0]);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: () => apiFetch<Group>('/v1/groups', { method: 'POST', body: JSON.stringify({ name, currency }) }),
    onSuccess: async (group) => {
      await queryClient.invalidateQueries({ queryKey: ME_KEY });
      void navigate(`/g/${group.id}/settings`);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };
  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span>{t.start.groupName}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.start.groupNamePlaceholder} required maxLength={80} />
      </label>
      <label className="field">
        <span>{t.group.currency}</span>
        <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
          {GROUP_CURRENCIES.map((code) => <option key={code} value={code}>{code} · {f.currency(code)}</option>)}
        </select>
        <span className="hint">{t.start.currencyHint}</span>
      </label>
      {create.isError && <p className="error" role="alert">{errorText(create.error)}</p>}
      <button type="submit" className="button primary" disabled={create.isPending}>{t.start.create}</button>
    </form>
  );
}
