import { lazy, Suspense, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { loadChunk } from '../app/lazy';
import { CreditSheet } from '../components/CreditSheet';
import { useFeedback } from '../components/feedback-context';
import { ChevronLeftIcon, PencilIcon, PlusIcon } from '../components/Icons';
import { queryState } from '../components/queryState';
import { TaskRow } from '../components/TaskRow';
import { WaitingTicks } from '../components/WaitingTicks';
import { useBoard } from '../hooks/useBoard';
import { useGroupId } from '../hooks/useGroupData';
import { useListActions } from '../hooks/useListActions';
import { useSession } from '../hooks/useSession';
import { useTaskSheet } from '../hooks/useTaskSheet';
import { useTicking } from '../hooks/useTicking';
import { useT } from '../i18n';
import { errorText } from '../lib/api';
import { newKey } from '../lib/ids';
import { byDue, LIST_SECTIONS, listSection } from '../lib/tasks';

// Opened now and then: their own chunks, which the service worker keeps for offline use
const EditList = lazy(() => loadChunk(() => import('../components/EditList')).then((m) => ({ default: m.EditList })));
const SuggestionSheet = lazy(() => loadChunk(() => import('../components/SuggestionSheet')).then((m) => ({ default: m.SuggestionSheet })));

/** One list: a line to add a task, and its tasks in parts: due, later, some day, done. */
export function ListPage() {
  const t = useT();
  const gid = useGroupId();
  const me = useSession();
  const listId = Number(useParams().listId);
  const b = useBoard();
  const ticking = useTicking(b);
  const taskSheet = useTaskSheet(b, ticking);
  const { toast } = useFeedback();
  const { quickAdd } = useListActions();
  const [title, setTitle] = useState('');
  const [editing, setEditing] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  // One key per line typed: Enter pressed again after a lost answer adds it once
  const key = useRef(newKey());
  const state = queryState([b.query], !!b.board);
  const list = b.board?.lists.find((item) => item.id === listId);

  const back = (
    <Link className="back" to={`/g/${gid}/lists`}>
      <ChevronLeftIcon />
      {t.lists.allLists}
    </Link>
  );
  if (state) return <>{back}{state}</>;
  if (!list) return <>{back}<p className="empty">{t.errors.list_not_found({})}</p></>;

  const tasks = b.board!.tasks.filter((task) => task.list_id === list.id).sort(byDue);
  const parts = LIST_SECTIONS.map((section) => [section, tasks.filter((task) => listSection(task) === section)] as const);
  const add = (event: FormEvent) => {
    event.preventDefault();
    const text = title.trim();
    if (!text) return;
    quickAdd.mutate(
      { listId: list.id, title: text, key: key.current },
      {
        onSuccess: () => {
          key.current = newKey();
          setTitle('');
          toast(t.lists.added(text));
        },
      },
    );
  };

  return (
    <>
      {back}
      <div className="head-row">
        <h1>{list.name}</h1>
        <button type="button" className="icon-button" aria-label={t.lists.edit} onClick={() => setEditing(true)}>
          <PencilIcon />
        </button>
      </div>
      {list.archived && <p className="notice info">{t.lists.archivedNote}</p>}
      <WaitingTicks b={b} />
      {!list.archived && (
        <>
          <form className="quick-add" onSubmit={add}>
            <label className="sr-only" htmlFor="quick-add">
              {t.lists.addTask}
            </label>
            <input
              id="quick-add"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t.lists.addPlaceholder}
              maxLength={120}
              autoComplete="off"
              enterKeyHint="enter"
            />
            <button type="submit" className="button primary" disabled={!title.trim() || quickAdd.isPending}>
              {t.lists.add}
            </button>
          </form>
          {quickAdd.isError && (
            <p className="error" role="alert">
              {errorText(quickAdd.error)}
            </p>
          )}
          <p className="m-0">
            <Link className="button small quiet" to={`/g/${gid}/tasks/new?list=${list.id}`}>
              <PlusIcon />
              {t.lists.newTask}
            </Link>
          </p>
        </>
      )}
      {tasks.length === 0 ? (
        <>
          <p className="empty">{t.lists.empty}</p>
          {!list.archived && (
            <p className="m-0">
              <button type="button" className="button" onClick={() => setSuggesting(true)}>
                {t.suggest.open}
              </button>
            </p>
          )}
        </>
      ) : (
        parts.map(([section, items]) =>
          items.length === 0 ? null : (
            <section key={section} aria-labelledby={`list-${section}`}>
              <h2 className="label mt-1" id={`list-${section}`}>
                {t.lists.section[section]} <span className="count">{items.length}</span>
              </h2>
              <ul className="list card">
                {items.map((task) => (
                  <TaskRow key={task.id} task={task} gid={gid} me={me.id} today={b.today} members={b.members} onTick={ticking.toggle} onOpen={taskSheet.open} />
                ))}
              </ul>
            </section>
          ),
        )
      )}
      {taskSheet.sheet}
      {suggesting && (
        <Suspense fallback={null}>
          <SuggestionSheet listId={list.id} today={b.today} onClose={() => setSuggesting(false)} />
        </Suspense>
      )}
      <CreditSheet ticking={ticking} members={b.members} me={me.id} />
      {editing && (
        <Suspense fallback={null}>
          <EditList list={list} lists={b.board!.lists} onClose={() => setEditing(false)} />
        </Suspense>
      )}
    </>
  );
}
