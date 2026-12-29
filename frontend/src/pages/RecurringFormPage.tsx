import { useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Conflict } from '../components/Conflict';
import { ExpenseFields } from '../components/ExpenseFields';
import { queryState } from '../components/queryState';
import { useFeedback } from '../components/feedback-context';
import { useExpenseForm } from '../hooks/useExpenseForm';
import { useGroup, useGroupId, useGroupMutation, useRecurring } from '../hooks/useGroupData';
import { useOnline } from '../hooks/useOnline';
import { useOpened } from '../hooks/useOpened';
import { usePeople } from '../hooks/usePeople';
import { useSession } from '../hooks/useSession';
import { useI18n, useT } from '../i18n';
import { errorText } from '../lib/api';
import { addDays, todayIn } from '../lib/dates';
import { blankExpense, fieldsOf } from '../lib/expense';
import type { Group, Recurring, RecurringUnit, RecurringWrite } from '../lib/types';

const UNITS: RecurringUnit[] = ['week', 'month', 'year'];
/** As far back as the server goes */
const MAX_DAYS_BACK = 366;

export function NewRecurringPage() {
  const group = useGroup();
  return queryState([group], !!group.data) ?? <Form group={group.data!} />;
}

/** Stopping it, going on and every date that is entered make a new version too, but change nothing in the form. */
const sameToChange = (before: Recurring, now: Recurring) => {
  const shown = ({ expense, every, unit, starts_on, ends_on }: Recurring) => JSON.stringify([expense, every, unit, starts_on, ends_on]);
  return shown(before) === shown(now);
};

export function EditRecurringPage() {
  const t = useT();
  const group = useGroup();
  const id = Number(useParams().recurringId);
  const recurring = useRecurring();
  const item = recurring.data?.find((one) => one.id === id);
  const { opened, round, reload, outdated } = useOpened<Recurring>({
    data: item,
    isFetching: recurring.isFetching,
    refetch: () => recurring.refetch().then(({ data }) => ({ data: data?.find((one) => one.id === id) })),
  }, sameToChange);
  if (recurring.data && !recurring.isFetching && !item && !opened) return <p className="empty">{t.recurring.none}</p>;
  const waiting = queryState([group, recurring], !!group.data && !!opened);
  if (waiting) return waiting;
  return (
    <>
      <Form key={round} group={group.data!} item={opened!} reload={reload} outdated={outdated} />
      {item && <Running item={item} />}
    </>
  );
}

interface FormProps {
  group: Group;
  /** The one to change; without it a new one */
  item?: Recurring;
  reload?: () => void;
  outdated?: ReturnType<typeof useOpened<Recurring>>['outdated'];
}

function Form({ group, item, reload, outdated }: FormProps) {
  const { t, lang } = useI18n();
  const r = t.recurring;
  const me = useSession();
  const people = usePeople();
  const online = useOnline();
  const navigate = useNavigate();
  const { toast } = useFeedback();
  const today = todayIn(group.effective_timezone);
  const [every, setEvery] = useState(item?.every ?? 1);
  const [unit, setUnit] = useState<RecurringUnit>(item?.unit ?? 'month');
  const [start, setStart] = useState(item?.starts_on ?? today);
  const [end, setEnd] = useState(item?.ends_on ?? '');
  const blank = item ? undefined : blankExpense(group, me.id, today, lang);
  const form = useExpenseForm(() => (item ? fieldsOf(item.expense, today, group.currency, lang) : blank!), group, { usual: blank });
  const save = useGroupMutation<RecurringWrite & { version?: number }>(item ? 'PUT' : 'POST', () => (item ? `/recurring/${item.id}` : '/recurring'), (body) => body);
  const conflict = outdated?.(save) ?? false;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const expense = form.finish();
    if (!expense || save.isPending || conflict) return;
    save.mutate({ expense, every, unit, starts_on: start, ends_on: end || null, ...(item && { version: item.version }) }, {
      onSuccess: () => {
        // What was due until today is entered at once: that must not come as a surprise
        toast(!item && start <= today ? r.savedAndEntered : t.common.saved);
        void navigate(`/g/${group.id}/recurring`, { replace: true, viewTransition: true });
      },
    });
  };
  const rhythm = (
    <fieldset className="plain rhythm">
      <div className="pair">
        <label className="field">
          <span>{r.every}</span>
          <select value={every} onChange={(e) => setEvery(Number(e.target.value))}>
            {Array.from({ length: 12 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
          </select>
        </label>
        <label className="field">
          <span>{r.unit}</span>
          <select value={unit} onChange={(e) => setUnit(e.target.value as RecurringUnit)}>
            {UNITS.map((one) => <option key={one} value={one}>{r.units[one](every)}</option>)}
          </select>
        </label>
      </div>
      <div className="pair">
        <label className="field">
          <span>{r.startsOn}</span>
          <input type="date" required value={start} min={item ? undefined : addDays(today, -MAX_DAYS_BACK)} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="field">
          <span>{r.endsOn}</span>
          <input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
        </label>
      </div>
      {!item && start <= today && <p className="hint m-0">{start < today ? r.startsHint : r.startsToday}</p>}
    </fieldset>
  );
  return (
    <>
      <h1>{item ? r.editTitle : r.newTitle}</h1>
      {item?.paused_at && item.pause_reason && <p className="notice">{r.reasons[item.pause_reason]}</p>}
      <form className="form expense-form" onSubmit={submit} noValidate>
        <ExpenseFields form={form} group={group} people={people} when={rhythm} recurring />
        {conflict && reload ? <Conflict onReload={reload} /> : save.isError && <p className="error m-0" role="alert">{errorText(save.error)}</p>}
        {!online && <p className="hint m-0">{t.offline.needsConnection}</p>}
        <button type="submit" className="button primary wide" disabled={save.isPending || !online || conflict || !start}>{t.common.save}</button>
      </form>
    </>
  );
}

/** Stop it for a while, let it go on, or end it for good: each happens at once, whatever stands in the form. */
function Running({ item }: { item: Recurring }) {
  const t = useT();
  const r = t.recurring;
  const gid = useGroupId();
  const navigate = useNavigate();
  const { confirm, toast } = useFeedback();
  const failed = (error: unknown) => toast(errorText(error));
  const pause = useGroupMutation<void>('POST', () => `/recurring/${item.id}/pause`);
  const resume = useGroupMutation<boolean>('POST', () => `/recurring/${item.id}/resume`, (catchUp) => ({ catch_up: catchUp }));
  const remove = useGroupMutation<void>('DELETE', () => `/recurring/${item.id}`);
  const goOn = (catchUp: boolean) => resume.mutate(catchUp, { onSuccess: () => toast(r.resumed), onError: failed });
  const ask = async () => {
    if (!(await confirm(r.confirmDelete(item.expense.title), { confirmLabel: r.delete, danger: true }))) return;
    try {
      await remove.mutateAsync();
    } catch (error) {
      failed(error);
      return;
    }
    toast(t.common.deleted);
    void navigate(`/g/${gid}/recurring`, { replace: true, viewTransition: true });
  };
  return (
    <section className="aside form">
      {item.paused_at && item.missed > 0 && <p className="m-0">{r.missed(item.missed)}</p>}
      <div className="button-row mt-0">
        {!item.paused_at && item.next_on && (
          <button type="button" className="button" onClick={() => pause.mutate(undefined, { onSuccess: () => toast(r.pausedNow), onError: failed })} disabled={pause.isPending}>{r.pause}</button>
        )}
        {item.paused_at && item.missed === 0 && <button type="button" className="button primary" onClick={() => goOn(false)} disabled={resume.isPending}>{r.resume}</button>}
        {item.paused_at && item.missed > 0 && (
          <>
            <button type="button" className="button primary" onClick={() => goOn(true)} disabled={resume.isPending}>{r.resumeCatchUp}</button>
            <button type="button" className="button" onClick={() => goOn(false)} disabled={resume.isPending}>{r.resumeSkip}</button>
          </>
        )}
        <button type="button" className="button danger" onClick={() => void ask()} disabled={remove.isPending}>{r.delete}</button>
      </div>
      <p className="hint m-0">{r.deleteText}</p>
    </section>
  );
}
