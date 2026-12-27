import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useFeedback } from '../../components/feedback-context';
import { TrashIcon, UndoIcon } from '../../components/Icons';
import { SettingRow } from '../../components/SettingRow';
import { useAbsencePath, type Absences } from '../../hooks/useAbsences';
import { useSession } from '../../hooks/useSession';
import { useT } from '../../i18n';
import { apiFetch, errorText } from '../../lib/api';
import { addDays } from '../../lib/dates';
import type { Absence } from '../../lib/types';

const EVERYONE = 'all';

/** One person or everyone, from a day to a day. */
export function AwayForm({ absences, onDone }: { absences: Absences; onDone: () => void }) {
  const a = useT().group.away;
  const { base, refresh } = useAbsencePath();
  const { toast } = useFeedback();
  const { today, members } = absences;
  const [who, setWho] = useState(String(useSession().id));
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const first = from || today;
  const last = to || first;
  const add = useMutation({
    mutationFn: () =>
      apiFetch<Absence>(base, {
        method: 'POST',
        body: JSON.stringify({ user_id: who === EVERYONE ? null : Number(who), from_on: first, to_on: last }),
      }),
    onSuccess: () => {
      toast(a.added);
      onDone();
    },
    onSettled: refresh,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate();
  };
  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span>{a.who}</span>
        <select value={who} onChange={(e) => setWho(e.target.value)}>
          {members.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}
          <option value={EVERYONE}>{a.everyone}</option>
        </select>
      </label>
      <div className="from-to">
        <label className="field">
          <span>{a.from}</span>
          <input type="date" value={first} onChange={(e) => setFrom(e.target.value)} required />
        </label>
        <label className="field">
          <span>{a.to}</span>
          <input type="date" value={last} min={first} onChange={(e) => setTo(e.target.value)} required />
        </label>
      </div>
      {add.isError && <p className="error m-0" role="alert">{errorText(add.error)}</p>}
      <button type="submit" className="button primary" disabled={add.isPending || !absences.ready}>{a.add}</button>
    </form>
  );
}

/**
 * An absence that was entered: ended early, or taken away. Tasks rest for it and turns pass over; nothing is
 * changed in the tasks, so without it everything is back.
 */
export function AbsenceActions({ absence, absences, onDone }: { absence: Absence; absences: Absences; onDone: () => void }) {
  const a = useT().group.away;
  const { base, refresh } = useAbsencePath();
  const { toast } = useFeedback();
  const { today } = absences;
  const remove = useMutation({
    mutationFn: () => apiFetch<void>(`${base}/${absence.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast(a.deleted);
      onDone();
    },
    onSettled: refresh,
  });
  // Back earlier than planned: the absence ended yesterday; one that began today is taken away
  const back = useMutation({
    mutationFn: async () => {
      if (absence.from_on < today) {
        await apiFetch<Absence>(`${base}/${absence.id}`, { method: 'PATCH', body: JSON.stringify({ to_on: addDays(today, -1) }) });
      } else {
        await apiFetch<void>(`${base}/${absence.id}`, { method: 'DELETE' });
      }
    },
    onSuccess: () => {
      toast(a.ended);
      onDone();
    },
    onSettled: refresh,
  });
  const busy = remove.isPending || back.isPending;
  const failed = remove.error ?? back.error;
  return (
    <>
      {failed && <p className="error" role="alert">{errorText(failed)}</p>}
      <ul className="group">
        {absences.running(absence) && <SettingRow icon={<UndoIcon />} title={a.backToday} value={a.backHint} onAct={() => back.mutate()} disabled={busy} />}
        <SettingRow icon={<TrashIcon />} title={a.delete} value={a.deleteHint} danger onAct={() => remove.mutate()} disabled={busy} />
      </ul>
    </>
  );
}
