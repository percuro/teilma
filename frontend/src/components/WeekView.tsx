import { useMemo } from 'react';
import type { useBoard } from '../hooks/useBoard';
import { useFormat } from '../hooks/useFormat';
import { useGroupId } from '../hooks/useGroupData';
import { useSession } from '../hooks/useSession';
import type { useTicking } from '../hooks/useTicking';
import { useT } from '../i18n';
import { shown, type Filter } from '../lib/tasks';
import type { Task } from '../lib/types';
import { weekPlan } from '../lib/week';
import { DueLeaf } from './DueLeaf';
import { TaskMeta, TaskRow } from './TaskRow';

interface Props {
  b: ReturnType<typeof useBoard>;
  filter: Filter;
  ticking: ReturnType<typeof useTicking>;
  onOpen: (task: Task) => void;
}

/**
 * The next seven days, day by day: what is due, and the further dates of what repeats, with
 * whose turn it will be. Worked out on the device from the board, so it also shows offline.
 */
export function WeekView({ b, filter, ticking, onOpen }: Props) {
  const t = useT();
  const w = t.week;
  const gid = useGroupId();
  const me = useSession();
  const format = useFormat();
  const today = b.today;
  const plan = useMemo(() => weekPlan(b.board?.tasks ?? [], b.here, me.id), [b.board, b.here, me.id]);
  const show = (task: Task) => shown(task, filter, me.id);
  const overdue = plan.overdue.filter(show);
  const row = (task: Task) => (
    <TaskRow key={task.id} task={task} gid={gid} me={me.id} today={today} members={b.members} onTick={ticking.toggle} onOpen={onOpen} />
  );
  const name = (day: string, index: number) => (index === 0 ? w.today(format.short(day)) : index === 1 ? w.tomorrow(format.short(day)) : format.long(day));

  return (
    <>
      <p className="hint week-hint">{w.hint}</p>
      {overdue.length > 0 && (
        <section aria-labelledby="week-overdue">
          <h2 className="label mt-1" id="week-overdue">
            {t.today.overdue} <span className="count">{overdue.length}</span>
          </h2>
          <ul className="list card">{overdue.map(row)}</ul>
        </section>
      )}
      {plan.days.map((entry, index) => {
        const due = entry.due.filter(show);
        const coming = entry.coming.filter(show);
        const id = `week-${entry.day}`;
        return (
          <section key={entry.day} aria-labelledby={id}>
            <h2 className="label mt-1" id={id}>
              {name(entry.day, index)} <span className="count">{due.length + coming.length}</span>
            </h2>
            {due.length + coming.length === 0 ? (
              <p className="free">{b.here.absences.lastDay(null, entry.day) !== null ? w.away : w.free}</p>
            ) : (
              <ul className="list card">
                {due.map(row)}
                {coming.map((task) => (
                  <li key={`${task.id}-${task.due_on}`} className="task coming">
                    <DueLeaf task={{ due_on: task.due_on, status: 'later' }} />
                    <span className="main">
                      <span className="title">{task.title}</span>
                      <TaskMeta task={task} me={me.id} today={today} members={b.members} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}
