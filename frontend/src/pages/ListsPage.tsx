import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { loadChunk } from '../app/lazy';
import { CreditSheet } from '../components/CreditSheet';
import { ChevronRightIcon, PlusIcon } from '../components/Icons';
import { queryState } from '../components/queryState';
import { TaskRow } from '../components/TaskRow';
import { useBoard } from '../hooks/useBoard';
import { useGroupId } from '../hooks/useGroupData';
import { useSession } from '../hooks/useSession';
import { useTaskSheet } from '../hooks/useTaskSheet';
import { useTicking } from '../hooks/useTicking';
import { useT } from '../i18n';
import { byDue, isOpen, matches } from '../lib/tasks';
import type { Task, TaskList } from '../lib/types';

// Opened now and then: its own chunk, which the service worker keeps for offline use
const NewList = lazy(() => loadChunk(() => import('../components/NewList')).then((m) => ({ default: m.NewList })));

/** The lists of the household, with what is open and overdue in each, and a search over all of them. */
export function ListsPage() {
  const t = useT();
  const gid = useGroupId();
  const me = useSession();
  const b = useBoard();
  const ticking = useTicking(b);
  const taskSheet = useTaskSheet(b, ticking);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const state = queryState([b.query], !!b.board);
  const lists = b.board?.lists ?? [];
  const current = lists.filter((list) => !list.archived);
  const archived = lists.filter((list) => list.archived);
  const names = new Map(current.map((list) => [list.id, list.name]));
  // Archived lists show their tasks nowhere, so the search leaves them out too
  const found = search.trim() ? (b.board?.tasks ?? []).filter((task) => names.has(task.list_id) && matches(task, search)).sort(byDue) : null;

  return (
    <>
      <div className="head-row">
        <h1>{t.lists.title}</h1>
        <button type="button" className="button small" onClick={() => setAdding(true)}>
          <PlusIcon />
          {t.lists.newList}
        </button>
      </div>
      {state ??
        (lists.length === 0 ? (
          <p className="empty">{t.lists.none}</p>
        ) : (
          <>
            {(b.board?.tasks.length ?? 0) > 0 && (
              <label className="field search-field">
                <span className="sr-only">{t.lists.search}</span>
                <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t.lists.searchPlaceholder} enterKeyHint="search" autoComplete="off" />
              </label>
            )}
            {found && (
              <section aria-labelledby="lists-found">
                <h2 className="label" id="lists-found" role="status">
                  {found.length === 0 ? t.lists.nothingFound : t.lists.found(found.length)}
                </h2>
                {found.length > 0 && (
                  <ul className="list card">
                    {found.map((task) => (
                      <TaskRow key={task.id} task={task} gid={gid} me={me.id} today={b.today} members={b.members} listName={names.get(task.list_id)} onTick={ticking.toggle} onOpen={taskSheet.open} />
                    ))}
                  </ul>
                )}
              </section>
            )}
            <ul className="list card" hidden={!!found}>
              {current.map((list) => (
                <ListLink key={list.id} gid={gid} list={list} tasks={b.board!.tasks} />
              ))}
            </ul>
            {archived.length > 0 && !found && (
              <>
                <h2 className="label mt-1">{t.lists.archived}</h2>
                <ul className="list card">
                  {archived.map((list) => (
                    <ListLink key={list.id} gid={gid} list={list} tasks={[]} />
                  ))}
                </ul>
              </>
            )}
          </>
        ))}
      {taskSheet.sheet}
      <CreditSheet ticking={ticking} members={b.members} me={me.id} />
      {adding && (
        <Suspense fallback={null}>
          <NewList onClose={() => setAdding(false)} />
        </Suspense>
      )}
    </>
  );
}

function ListLink({ gid, list, tasks }: { gid: number; list: TaskList; tasks: Task[] }) {
  const t = useT();
  const mine = tasks.filter((task) => task.list_id === list.id);
  const overdue = mine.filter((task) => task.status === 'overdue').length;
  const open = mine.filter(isOpen).length;
  return (
    <li>
      <Link className="list-link" to={`/g/${gid}/lists/${list.id}`}>
        <span className="title">{list.name}</span>
        {!list.archived && overdue > 0 && <span className="badge warn">{t.lists.overdue(overdue)}</span>}
        {!list.archived && (open > 0 ? <span className="badge">{t.lists.open(open)}</span> : <span className="badge ok">{t.lists.allDone}</span>)}
        <ChevronRightIcon />
      </Link>
    </li>
  );
}
