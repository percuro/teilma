import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CompletionRows } from '../components/CompletionRows';
import { CreditSheet } from '../components/CreditSheet';
import { useFeedback } from '../components/feedback-context';
import { ChevronLeftIcon } from '../components/Icons';
import { queryState } from '../components/queryState';
import { RuleEditor } from '../components/RuleEditor';
import { WhoEditor } from '../components/WhoEditor';
import { boardKey, useBoard, usePutResult } from '../hooks/useBoard';
import { postponeDays, usePostpone } from '../hooks/usePostpone';
import { groupKey, useGroupId } from '../hooks/useGroupData';
import { useSession } from '../hooks/useSession';
import { useTicking } from '../hooks/useTicking';
import { useT } from '../i18n';
import { apiFetch, errorText } from '../lib/api';
import { addDays } from '../lib/dates';
import { newKey } from '../lib/ids';
import { copyDraft, createBody, draftOf, freshDraft, missing, updateBody, type Draft } from '../lib/task-draft';
import type { Board, Completion, Task } from '../lib/types';

/** A task: written new, or changed, with what else can be done with it and what was done. */
export function TaskPage() {
  const t = useT();
  const gid = useGroupId();
  const { taskId } = useParams();
  const [search] = useSearchParams();
  const b = useBoard();
  const state = queryState([b.query], !!b.board);
  const back = (
    <Link className="back" to={`/g/${gid}/today`} onClick={(event) => goBack(event)}>
      <ChevronLeftIcon />
      {t.task.back}
    </Link>
  );
  if (state) return <>{back}{state}</>;
  const board = b.board!;
  const lists = board.lists.filter((list) => !list.archived);
  if (taskId === undefined) {
    if (lists.length === 0) return <>{back}<h1>{t.task.newTitle}</h1><p className="empty">{t.today.firstList}</p></>;
    const wanted = Number(search.get('list'));
    // "Copy" in a task's sheet: a new task that starts as that one
    const source = board.tasks.find((item) => item.id === Number(search.get('copy')));
    const from = source && lists.some((list) => list.id === source.list_id) ? source.list_id : null;
    const listId = from ?? (lists.some((list) => list.id === wanted) ? wanted : lists[0].id);
    return <>{back}<TaskForm key={source?.id ?? 'new'} b={b} task={null} listId={listId} copyOf={source} /></>;
  }
  const task = board.tasks.find((item) => item.id === Number(taskId));
  if (!task) return <>{back}<p className="empty">{t.tasks.gone}</p></>;
  return (
    <>
      {back}
      <TaskForm key={task.id} b={b} task={task} listId={task.list_id} />
      <MoreActions b={b} task={task} />
      <History task={task} />
    </>
  );
}

/** Back to where the task was opened from (Today or a list), or to Today after a reload. */
function goBack(event: { preventDefault: () => void }) {
  if ((window.history.state as { idx?: number } | null)?.idx) {
    event.preventDefault();
    window.history.back();
  }
}

function TaskForm({ b, task, listId, copyOf }: { b: ReturnType<typeof useBoard>; task: Task | null; listId: number; copyOf?: Task }) {
  const t = useT();
  const gid = useGroupId();
  const me = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useFeedback();
  const put = usePutResult();
  const [draft, setDraft] = useState<Draft>(() => (task ? draftOf(task, b.today) : copyOf ? copyDraft(copyOf, b.today, listId) : freshDraft(b.today, listId)));
  const [problem, setProblem] = useState<string | null>(null);
  // Saving a new task twice after a lost answer still makes one
  const key = useRef(newKey());
  const set = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));
  const lists = b.board!.lists.filter((list) => !list.archived || list.id === draft.listId);

  const save = useMutation({
    mutationFn: () =>
      task
        ? apiFetch<Task>(`/v1/groups/${gid}/tasks/${task.id}`, { method: 'PATCH', body: JSON.stringify(updateBody(draft, task)) })
        : apiFetch<Task>(`/v1/groups/${gid}/tasks`, {
            method: 'POST',
            body: JSON.stringify(createBody(draft)),
            headers: { 'Idempotency-Key': key.current },
          }),
    onSuccess: (saved) => {
      put(gid, { task: saved, completion: null });
      void queryClient.invalidateQueries({ queryKey: boardKey(gid) });
      toast(task ? t.common.saved : t.task.created);
      if ((window.history.state as { idx?: number } | null)?.idx) navigate(-1);
      else navigate(`/g/${gid}/lists/${saved.list_id}`);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const code = missing(draft);
    setProblem(code ? t.errors[code]({}) : null);
    if (!code) save.mutate();
  };
  const conflict = save.error && 'code' in save.error && (save.error as { code?: string }).code === 'changed_elsewhere';
  const reload = async () => {
    await queryClient.refetchQueries({ queryKey: boardKey(gid) });
    const fresh = queryClient.getQueryData<Board>(boardKey(gid))?.tasks.find((item) => item.id === task?.id);
    if (fresh) setDraft(draftOf(fresh, b.today));
    save.reset();
  };

  return (
    <>
      <h1>{task ? task.title : t.task.newTitle}</h1>
      {copyOf && <p className="hint mt-0">{t.task.copyHint(copyOf.title)}</p>}
      <form className="form" onSubmit={submit} noValidate>
        <label className="field">
          <span>{t.task.what}</span>
          <input type="text" value={draft.title} onChange={(e) => set({ title: e.target.value })} maxLength={120} required autoFocus={!task} />
        </label>
        <label className="field">
          <span>{t.task.list}</span>
          <select value={draft.listId} onChange={(e) => set({ listId: Number(e.target.value) })}>
            {lists.map((list) => (
              <option key={list.id} value={list.id}>{list.name}</option>
            ))}
          </select>
        </label>
        <RuleEditor draft={draft} task={task} set={set} />
        <WhoEditor draft={draft} task={task} members={b.members} active={b.active} me={me.id} set={set} />
        <label className="field mt-1">
          <span>{t.task.note}</span>
          <textarea value={draft.note} onChange={(e) => set({ note: e.target.value })} maxLength={1000} rows={2} />
        </label>
        {(problem || save.isError) && (
          <p className="error" role="alert">
            {problem ?? errorText(save.error)}{' '}
            {conflict && (
              <button type="button" className="button small" onClick={() => void reload()}>
                {t.task.reload}
              </button>
            )}
          </p>
        )}
        <div className="button-row">
          <button type="submit" className="button primary" disabled={!draft.title.trim() || save.isPending}>
            {t.common.save}
          </button>
        </div>
      </form>
    </>
  );
}

function MoreActions({ b, task }: { b: ReturnType<typeof useBoard>; task: Task }) {
  const t = useT();
  const f = t.task;
  const gid = useGroupId();
  const me = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { confirm, toast } = useFeedback();
  const ticking = useTicking(b);
  const today = b.today;
  const [earlier, setEarlier] = useState(addDays(today, -1));
  const [postponeTo, setPostponeTo] = useState('');

  const postpone = usePostpone(task, today);
  const remove = useMutation({
    mutationFn: () => apiFetch<void>(`/v1/groups/${gid}/tasks/${task.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: groupKey(gid) });
      toast(t.common.deleted);
      navigate(`/g/${gid}/lists/${task.list_id}`, { replace: true });
    },
  });
  const drop = async () => {
    if (await confirm(f.deleteConfirm(task.title), { danger: true, confirmLabel: f.deleteTask })) remove.mutate();
  };
  const error = postpone.error ?? remove.error;

  return (
    <section className="card mt-1" aria-labelledby="task-more">
      <h2 id="task-more" className="mt-0">{f.moreActions}</h2>
      {task.status === 'closed' ? (
        <div className="button-row">
          <button type="button" className="button" onClick={() => ticking.toggle(task)}>
            {f.reopen}
          </button>
        </div>
      ) : (
        <>
          <div className="button-row">
            <button type="button" className="button" onClick={() => ticking.done(task)}>
              {t.tasks.done}
            </button>
            <button type="button" className="button" onClick={() => ticking.ask({ task })}>
              {f.doneFor}
            </button>
            {task.rule.freq !== 'once' && (
              <button type="button" className="button" onClick={() => ticking.skip(task)}>
                {f.skip}
              </button>
            )}
          </div>
          {task.rule.freq !== 'once' && <p className="hint">{f.skipHint}</p>}
          <form
            className="repeat-row mt-1"
            onSubmit={(event) => {
              event.preventDefault();
              ticking.done(task, null, earlier);
            }}
          >
            <label className="field">
              <span>{f.doneOn}</span>
              <input type="date" value={earlier} min={addDays(today, -14)} max={today} required onChange={(e) => setEarlier(e.target.value)} />
            </label>
            <button type="submit" className="button">
              {f.doneEarlier}
            </button>
          </form>
          <h3 className="label mt-1">{f.postpone}</h3>
          <div className="chips" role="group" aria-label={f.postpone}>
            {postponeDays(today).map((choice) => (
              <button key={choice.key} type="button" className="chip" disabled={postpone.isPending} onClick={() => postpone.mutate(choice.day)}>
                {f[choice.key]}
              </button>
            ))}
          </div>
          <form
            className="repeat-row"
            onSubmit={(event) => {
              event.preventDefault();
              if (postponeTo) postpone.mutate(postponeTo);
            }}
          >
            <label className="field">
              <span className="sr-only">{f.postpone}</span>
              <input type="date" value={postponeTo} min={today} onChange={(e) => setPostponeTo(e.target.value)} />
            </label>
            <button type="submit" className="button" disabled={!postponeTo || postpone.isPending}>
              {f.postpone}
            </button>
          </form>
          <p className="hint">{f.postponeHint}</p>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {errorText(error)}
        </p>
      )}
      <div className="button-row">
        <button type="button" className="button danger" disabled={remove.isPending} onClick={() => void drop()}>
          {f.deleteTask}
        </button>
      </div>
      <CreditSheet ticking={ticking} members={b.members} me={me.id} />
    </section>
  );
}

function History({ task }: { task: Task }) {
  const t = useT();
  const gid = useGroupId();
  // Follows the task: every tick changes its version
  const history = useQuery({
    queryKey: [...groupKey(gid), `/tasks/${task.id}/history`, task.version],
    queryFn: () => apiFetch<Completion[]>(`/v1/groups/${gid}/tasks/${task.id}/history`),
  });
  return (
    <section aria-labelledby="task-history">
      <h2 id="task-history" className="label mt-1">{t.task.history}</h2>
      {queryState([history], !!history.data) ??
        (history.data!.length === 0 ? <p className="empty">{t.task.noHistory}</p> : <CompletionRows completions={history.data!} withTitle={false} />)}
    </section>
  );
}
