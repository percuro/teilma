import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Conflict } from '../components/Conflict';
import { DateField } from '../components/DateField';
import { DiscardDraft, DraftNotice } from '../components/DraftNotice';
import { ExpenseFields } from '../components/ExpenseFields';
import { queryState } from '../components/queryState';
import { ReceiptSection } from '../components/ReceiptSection';
import { useFeedback } from '../components/feedback-context';
import { useExpenseSave, useSaveMessage, type PendingPhoto } from '../hooks/useDrafts';
import { useExpenseForm } from '../hooks/useExpenseForm';
import { useEntries, useEntry, useGroup, useGroupMutation } from '../hooks/useGroupData';
import { useMeta } from '../hooks/useMeta';
import { useOnline } from '../hooks/useOnline';
import { useOpened } from '../hooks/useOpened';
import { usePeople } from '../hooks/usePeople';
import { useSession } from '../hooks/useSession';
import { useI18n } from '../i18n';
import { errorText } from '../lib/api';
import { todayIn } from '../lib/dates';
import { findDraft, type Draft } from '../lib/drafts';
import { blankExpense, bodyOf, fieldsOf } from '../lib/expense';
import { carriedTo, carryTo, dropCarried, rememberGroup } from '../lib/last-group';
import type { Entry, ExpenseWrite, Group } from '../lib/types';
import { PaymentForm } from './PaymentPage';

/** A new expense, or one that waits on this device (`?draft=`). */
export function NewExpensePage() {
  const group = useGroup();
  const [params] = useSearchParams();
  const wanted = params.get('draft') ?? '';
  // Another draft is another form: nothing typed for the one may end up in the other. By the address,
  // not by what is found: the draft is gone as soon as it is saved, and the form has still to say so
  return queryState([group], !!group.data) ?? <NewExpense key={`${group.data!.id}-${wanted}`} group={group.data!} draft={findDraft(wanted)} />;
}

function NewExpense({ group, draft: opened }: { group: Group; draft: Draft | undefined }) {
  const { t, lang } = useI18n();
  const me = useSession();
  const people = usePeople();
  const navigate = useNavigate();
  const { toast } = useFeedback();
  const said = useSaveMessage();
  // It is sent meanwhile, or the store changes for another reason: the form keeps what it was opened with
  const [draft] = useState(opened);
  const [carried] = useState(() => carriedTo(group.id));
  useEffect(dropCarried, []);
  const [photos, setPhotos] = useState<PendingPhoto[]>(carried?.photos ?? []);
  const receipts = useMeta().data?.receipts ?? true;
  const earlier = useEntries('').data?.pages.flatMap((page) => page.items) ?? [];
  const zone = group.effective_timezone;
  const blank = blankExpense(group, me.id, todayIn(zone), lang);
  const form = useExpenseForm(
    () => {
      if (draft) return fieldsOf(draft.action, draft.action.date, group.currency, lang);
      if (!carried) return blank;
      const { title, note, category, date, amount } = carried;
      return { ...blank, title, note, category, date, amount };
    },
    group,
    { usual: draft ? undefined : blank },
  );
  const save = useExpenseSave(draft, photos);
  const switchTo = (id: number) => {
    carryTo(id, { ...form.fields, photos });
    void navigate(`/g/${id}/new`, { replace: true });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = form.finish();
    if (!body || save.isPending) return;
    save.mutate({ ...body, date: form.fields.date }, {
      onSuccess: (saved) => {
        photos.forEach((photo) => URL.revokeObjectURL(photo.url));
        rememberGroup(group.id);
        toast(said(saved));
        void navigate(`/g/${group.id}`, { replace: true, viewTransition: true });
      },
    });
  };
  return (
    <>
      <h1>{t.form.newTitle}</h1>
      {draft && <DraftNotice draft={draft} />}
      <form className="form expense-form" onSubmit={submit} noValidate>
        {me.groups.length > 1 && !draft && (
          <label className="field">
            <span>{t.form.group}</span>
            <select value={group.id} onChange={(e) => switchTo(Number(e.target.value))}>
              {me.groups.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
            </select>
          </label>
        )}
        <ExpenseFields
          form={form} group={group} people={people} earlier={draft ? undefined : earlier}
          when={<DateField value={form.fields.date} zone={zone} onChange={(date) => form.set({ date })} />}
          more={{
            content: <ReceiptSection entryId={null} receipts={[]} draftId={draft?.id} pending={photos} onPendingChange={setPhotos} />,
            holds: receipts ? t.form.receipts(photos.length) : '',
            // A draft may have photos waiting
            open: !!draft || photos.length > 0,
          }}
        />
        {save.isError && <p className="error m-0" role="alert">{errorText(save.error)}</p>}
        <div className="button-row wide">
          <button type="submit" className="button primary" disabled={save.isPending}>{t.common.save}</button>
          {draft && <DiscardDraft draft={draft} />}
        </div>
      </form>
    </>
  );
}

/** Change a saved expense or payment. */
export function EditEntryPage() {
  const { t } = useI18n();
  const group = useGroup();
  const query = useEntry(Number(useParams().entryId));
  const { opened, round, reload, outdated } = useOpened(query);
  const waiting = queryState([group, query], !!group.data && !!opened);
  if (waiting) return waiting;
  if (opened!.deleted_at) return <p className="empty">{t.entry.gone}</p>;
  const Form = opened!.kind === 'payment' ? PaymentForm : EditExpense;
  return <Form key={round} group={group.data!} entry={opened!} reload={reload} outdated={outdated} />;
}

interface EditExpenseProps {
  group: Group;
  entry: Entry;
  reload: () => void;
  outdated: ReturnType<typeof useOpened>['outdated'];
}

function EditExpense({ group, entry, reload, outdated }: EditExpenseProps) {
  const { t, lang } = useI18n();
  const people = usePeople();
  const navigate = useNavigate();
  const online = useOnline();
  const { toast } = useFeedback();
  const kept = entry.rate_source === 'ecb' && entry.rate
    ? { currency: entry.currency, date: entry.date, rate: entry.rate, rate_date: entry.rate_date }
    : undefined;
  const form = useExpenseForm(() => fieldsOf(bodyOf(entry), entry.date, group.currency, lang), group, { kept });
  const save = useGroupMutation<ExpenseWrite & { version: number }>('PUT', () => `/expenses/${entry.id}`, (body) => body);
  const conflict = outdated(save);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = form.finish();
    if (!body || save.isPending || conflict) return;
    save.mutate({ ...body, date: form.fields.date, version: entry.version }, {
      onSuccess: () => {
        toast(t.common.saved);
        void navigate(`/g/${group.id}/entries/${entry.id}`, { replace: true, viewTransition: true });
      },
    });
  };
  return (
    <>
      <h1>{t.form.editTitle}</h1>
      <form className="form expense-form" onSubmit={submit} noValidate>
        <ExpenseFields form={form} group={group} people={people} when={<DateField value={form.fields.date} zone={group.effective_timezone} onChange={(date) => form.set({ date })} />} />
        {conflict ? <Conflict onReload={reload} /> : save.isError && <p className="error m-0" role="alert">{errorText(save.error)}</p>}
        {!online && <p className="hint m-0">{t.offline.needsConnection}</p>}
        <button type="submit" className="button primary wide" disabled={save.isPending || !online || conflict}>{t.common.save}</button>
      </form>
    </>
  );
}
