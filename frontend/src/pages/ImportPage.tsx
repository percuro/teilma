import { useState, type ChangeEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useFeedback } from '../components/feedback-context';
import { MoreFields } from '../components/MoreFields';
import { queryState } from '../components/queryState';
import { useFormat } from '../hooks/useFormat';
import { useGroup, useGroupMutation } from '../hooks/useGroupData';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { errorText } from '../lib/api';
import { addDays } from '../lib/dates';
import { balancesOf, guessPerson, MAX_ENTRIES, readSplitwise, type Taken } from '../lib/splitwise';
import type { Group } from '../lib/types';

/** Nobody exports that much; the file is read here, only what is in it is sent */
const MAX_FILE = 5_000_000;

/** Takes a group over from Splitwise, as long as nothing is entered in this one. */
export function ImportPage() {
  const group = useGroup();
  return queryState([group], !!group.data) ?? <Import group={group.data!} />;
}

function Import({ group }: { group: Group }) {
  const w = useT().importing;
  const possible = group.my_role === 'admin' && !group.currency_locked;
  const [file, setFile] = useState<{ number: number; taken: Taken | null } | null>(null);
  const read = async (event: ChangeEvent<HTMLInputElement>) => {
    const [chosen] = event.target.files ?? [];
    if (!chosen) return;
    const taken = chosen.size <= MAX_FILE ? readSplitwise(await chosen.text(), addDays(group.today, 1)) : null;
    setFile((before) => ({ number: (before?.number ?? 0) + 1, taken }));
  };
  // With a file it stays as it is: once it is taken over there are entries in the group
  if (!possible && !file) {
    return (
      <>
        <h1>{w.title}</h1>
        <p>{w.notPossible}</p>
        <Link className="button" to={`/g/${group.id}/settings`} viewTransition>{w.back}</Link>
      </>
    );
  }
  return (
    <>
      <h1>{w.title}</h1>
      <div className="card form">
        <p className="m-0">{w.how}</p>
        <label className="field">
          <span>{w.file}</span>
          <input type="file" accept=".csv,text/csv" onChange={(event) => void read(event)} />
        </label>
        {file && !file.taken && <p className="error m-0" role="alert">{w.unreadable}</p>}
        {file?.taken && <Check key={file.number} taken={file.taken} group={group} />}
      </div>
    </>
  );
}

const NEW = 'new';

/** What was found, who is who, and what stays behind. */
function Check({ taken, group }: { taken: Taken; group: Group }) {
  const t = useT();
  const w = t.importing;
  const f = useFormat();
  const me = useSession();
  const navigate = useNavigate();
  const { toast } = useFeedback();
  const members = group.members.filter((member) => member.active);
  const [who, setWho] = useState(() => taken.names.map((name) => String(guessPerson(name, members)?.user_id ?? NEW)));
  const send = useGroupMutation<unknown>('POST', () => '/import', (body) => body);
  const balances = balancesOf(taken);
  const chosen = who.filter((one) => one !== NEW);
  const twice = new Set(chosen).size < chosen.length;
  const count = taken.entries.length;
  const days = taken.entries.map((entry) => entry.date).sort();
  const left = taken.skipped.length + taken.others.reduce((sum, other) => sum + other.count, 0);
  const money = (cents: number) => f.money(Math.abs(cents), taken.currency);
  const submit = () =>
    send.mutate(
      {
        source: 'Splitwise',
        currency: taken.currency,
        people: taken.names.map((name, i) => (who[i] === NEW ? { name } : { user_id: Number(who[i]) })),
        entries: taken.entries,
      },
      {
        onSuccess: () => {
          toast(w.done(count));
          // The figures to compare with the other app
          navigate(`/g/${group.id}/balances`, { replace: true });
        },
      },
    );
  if (count === 0) return <p className="error m-0" role="alert">{w.unreadable}</p>;
  if (count > MAX_ENTRIES) return <p className="error m-0" role="alert">{w.tooMany(MAX_ENTRIES)}</p>;
  return (
    <>
      <p className="m-0" role="status"><b>{w.found(count, f.date(days[0]), f.date(days[count - 1]), f.currency(taken.currency))}</b></p>
      <fieldset className="plain form">
        <legend><b>{w.who}</b></legend>
        <p className="hint m-0">{w.whoHint}</p>
        {taken.names.map((name, i) => (
          <label className="field" key={i}>
            <span>{name}</span>
            <select value={who[i]} onChange={(event) => setWho(who.map((one, at) => (at === i ? event.target.value : one)))}>
              <option value={NEW}>{w.asNew(name)}</option>
              {members.map((member) => <option key={member.user_id} value={member.user_id}>{member.user_id === me.id ? w.you(member.display_name) : member.display_name}</option>)}
            </select>
            <span className="hint">{balances[i] === 0 ? w.even : (balances[i] > 0 ? w.gets : w.owes)(money(balances[i]))}</span>
          </label>
        ))}
      </fieldset>
      {left > 0 && (
        <MoreFields title={w.left(left)} holds={w.leftWhy}>
          <ul className="m-0">
            {taken.others.map((other) => <li key={other.currency}>{w.otherCurrency(other.count, other.currency)}</li>)}
            {taken.skipped.map((row) => <li key={row.line}>{w.skipped(row.title, row.line)}</li>)}
          </ul>
        </MoreFields>
      )}
      {twice && <p className="error m-0" role="alert">{w.twice}</p>}
      {!who.includes(String(me.id)) && <p className="hint m-0">{w.withoutYou}</p>}
      {send.isError && <p className="error m-0" role="alert">{errorText(send.error)}</p>}
      <button type="button" className="button primary" onClick={submit} disabled={twice || send.isPending}>{w.submit(count)}</button>
      <p className="hint m-0">{w.undo}</p>
    </>
  );
}
