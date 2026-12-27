import { lazy, Suspense, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { loadChunk } from '../app/lazy';
import { CreditSheet } from '../components/CreditSheet';
import { DayTiles } from '../components/DayTiles';
import { DoneToday } from '../components/DoneToday';
import { PlusIcon } from '../components/Icons';
import { queryState } from '../components/queryState';
import { Loading } from '../components/Status';
import { Tabs } from '../components/Tabs';
import { QuickAdd } from '../components/QuickAdd';
import { TaskRow } from '../components/TaskRow';
import { WaitingTicks } from '../components/WaitingTicks';
import { useBoard } from '../hooks/useBoard';
import { useFormat } from '../hooks/useFormat';
import { useGroupId } from '../hooks/useGroupData';
import { useSession } from '../hooks/useSession';
import { useTaskSheet } from '../hooks/useTaskSheet';
import { useTicking } from '../hooks/useTicking';
import { useT } from '../i18n';
import { addDays } from '../lib/dates';
import { doneToday } from '../lib/done-today';
import { readTodayFilter, writeTodayFilter } from '../lib/storage';
import { byDue, shown, type Filter } from '../lib/tasks';
import type { Task } from '../lib/types';
import { weekSoFar } from '../lib/week-so-far';

const SECTIONS = ['overdue', 'today', 'soon'] as const;
const VIEWS = ['today', 'week'] as const;

// Looked at now and then: their own chunks, which the service worker keeps for offline use
const WeekView = lazy(() => loadChunk(() => import('../components/WeekView')).then((m) => ({ default: m.WeekView })));
const SuggestionSheet = lazy(() => loadChunk(() => import('../components/SuggestionSheet')).then((m) => ({ default: m.SuggestionSheet })));

/** What is overdue, due today and soon: the place a household opens with. */
export function TodayPage() {
  const t = useT();
  const gid = useGroupId();
  const me = useSession();
  const b = useBoard();
  const ticking = useTicking(b);
  const taskSheet = useTaskSheet(b, ticking);
  const [filter, setFilter] = useState<Filter>(readTodayFilter);
  const [suggesting, setSuggesting] = useState(false);
  const [showPaused, setShowPaused] = useState(false);
  const format = useFormat();
  const [, setParams] = useSearchParams();
  const state = queryState([b.query], !!b.board);

  const choose = (value: Filter) => {
    setFilter(value);
    writeTodayFilter(value);
  };
  const tasks = (b.board?.tasks ?? []).filter((task) => shown(task, filter, me.id)).sort(byDue);
  const sections = SECTIONS.map((status) => [status, tasks.filter((task) => task.status === status)] as const);
  const paused = tasks.filter((task) => task.status === 'paused');
  // The household, or oneself, is away today: said first, since it explains an empty day
  const away = b.here.absences.rest({ resume_on: null, people: [me.id] }, b.today);
  const noList = b.board && b.board.lists.filter((list) => !list.archived).length === 0;
  const empty = filter === 'mine' ? t.today.nothingMine : filter === 'open' ? t.today.nothingOpen : t.today.nothingDue;
  const done = useMemo(
    () => doneToday(b.board?.recent ?? [], b.pending, b.board?.tasks ?? [], b.today, filter, me.id),
    [b.board, b.pending, b.today, filter, me.id],
  );
  const week = useMemo(
    () => weekSoFar(b.board?.recent ?? [], b.pending, b.board?.tasks ?? [], b.today, filter, me.id),
    [b.board, b.pending, b.today, filter, me.id],
  );
  // How far the day is: what counted as done against what is still due today or overdue
  const ticked = done.filter((entry) => entry.kind === 'done').length;
  const left = sections[0][1].length + sections[1][1].length;

  return (
    <>
      <div className="head-row">
        <div className="grow">
          <h1>{t.today.title}</h1>
          {b.today && <p className="subtle">{format.long(b.today)}</p>}
        </div>
        {!noList && (
          <Link className="button small" to={`/g/${gid}/tasks/new`}>
            <PlusIcon />
            {t.today.newTask}
          </Link>
        )}
      </div>
      {state ?? (
        <>
          <WaitingTicks b={b} />
          {noList ? (
            <section className="card start-card" aria-labelledby="start-with">
              <h2 id="start-with" className="mt-0">{t.suggest.start}</h2>
              <p>{t.suggest.startHint}</p>
              <div className="button-row">
                <button type="button" className="button primary" onClick={() => setSuggesting(true)}>
                  {t.suggest.open}
                </button>
                <Link className="button" to={`/g/${gid}/lists`}>
                  {t.suggest.ownList}
                </Link>
              </div>
            </section>
          ) : (
            <>
              <QuickAdd b={b} />
              <Tabs id="today" tabs={VIEWS} labels={{ today: t.today.title, week: t.week.title }} label={t.week.view}>
                {(view) => (
                  <>
                    <div className="chips" role="group" aria-label={t.today.show}>
                      {(['mine', 'all', 'open'] as const).map((value) => (
                        <button key={value} type="button" className="chip" aria-pressed={filter === value} onClick={() => choose(value)}>
                          {t.today[value]}
                        </button>
                      ))}
                    </div>
                    {view === 'week' ? (
                      <Suspense fallback={<Loading />}>
                        <WeekView b={b} filter={filter} ticking={ticking} onOpen={taskSheet.open} />
                      </Suspense>
                    ) : (
                      <>
                        {away && (
                          <p className="notice info away-notice">
                            {away.why === 'household' ? t.today.awayHousehold(format.long(away.back_on)) : t.today.awayMe(format.long(addDays(away.back_on, -1)))}{' '}
                            <Link to={`/g/${gid}/household#away`}>{t.today.awayChange}</Link>
                          </p>
                        )}
                        {!away && (ticked > 0 || left > 0 || week.some((day) => day.all > 0)) && (
                          <DayTiles done={ticked} left={left} overdue={sections[0][1].length} week={week} today={b.today} onWeek={() => setParams({ tab: 'week' }, { replace: true })} />
                        )}
                        {sections.every(([, items]) => items.length === 0) && !(ticked > 0 && left === 0) && !away && <p className="empty">{empty}</p>}
                        {sections.map(([status, items]) =>
                          items.length === 0 ? null : (
                            <section key={status} aria-labelledby={`today-${status}`}>
                              <h2 className="label mt-1" id={`today-${status}`}>
                                {t.today[status]} <span className="count">{items.length}</span>
                              </h2>
                              <ul className="list card">
                                {items.map((task: Task) => (
                                  <TaskRow key={task.id} task={task} gid={gid} me={me.id} today={b.today} members={b.members} onTick={ticking.toggle} onOpen={taskSheet.open} />
                                ))}
                              </ul>
                            </section>
                          ),
                        )}
                        <DoneToday entries={done} ticking={ticking} />
                        {paused.length > 0 && (
                          <section aria-labelledby="today-paused" className="paused-part">
                            <h2 className="sr-only" id="today-paused">
                              {t.today.paused} {paused.length}
                            </h2>
                            <button type="button" className="button small quiet" aria-expanded={showPaused} onClick={() => setShowPaused(!showPaused)}>
                              {showPaused ? t.today.hidePaused : t.today.showPaused(paused.length)}
                            </button>
                            {showPaused && (
                              <ul className="list card">
                                {paused.map((task) => (
                                  <TaskRow key={task.id} task={task} gid={gid} me={me.id} today={b.today} members={b.members} onTick={ticking.toggle} onOpen={taskSheet.open} />
                                ))}
                              </ul>
                            )}
                          </section>
                        )}
                      </>
                    )}
                  </>
                )}
              </Tabs>
            </>
          )}
        </>
      )}
      {taskSheet.sheet}
      {suggesting && (
        <Suspense fallback={null}>
          <SuggestionSheet listId={null} today={b.today} onClose={() => setSuggesting(false)} />
        </Suspense>
      )}
      <CreditSheet ticking={ticking} members={b.members} me={me.id} />
    </>
  );
}
