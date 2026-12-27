import { Link } from 'react-router-dom';
import { useFormat } from '../hooks/useFormat';
import { useT } from '../i18n';
import { daysBetween } from '../lib/dates';
import { describeRule } from '../lib/rule-text';
import type { Member, Task } from '../lib/types';
import { Avatar } from './Avatar';
import { DueLeaf } from './DueLeaf';
import { CheckIcon, RepeatIcon } from './Icons';
import { sparks } from '../lib/touch';

interface MetaProps {
  task: Task;
  me: number;
  today: string;
  members: Member[];
  /** The list the task is in, where tasks of several lists stand together */
  listName?: string;
}

/** The line under a task's title: since when it is overdue, how often it comes, and whose it is. */
export function TaskMeta({ task, me, today, members, listName }: MetaProps) {
  const t = useT();
  const format = useFormat();
  const assignee = members.find((m) => m.user_id === task.assignee_id);
  const mine = task.assignee_id === me;
  const name = mine ? t.tasks.me : (assignee?.display_name ?? '');
  return (
    <span className="meta">
      {task.status === 'paused' && task.rest && <span className="resting">{t.tasks.rest[task.rest.why](format.short(task.rest.back_on))}</span>}
      {task.status === 'overdue' && <span className="since">{t.tasks.since(task.overdue_days)}</span>}
      {task.missed > 0 && <span>{t.tasks.missed(task.missed)}</span>}
      {task.rule.freq !== 'once' ? (
        <span>
          <RepeatIcon /> {describeRule(task.rule, task.anchor_on, t)}
        </span>
      ) : (
        <span>{task.due_on ? t.rule.once : t.rule.someday}</span>
      )}
      {task.rule.base === 'floating' && task.last_done_on && (
        <span>{t.tasks.doneAgo(daysBetween(task.last_done_on, today))}</span>
      )}
      {assignee ? (
        <span className="who">
          <Avatar member={assignee} me={mine} />
          {task.assign_mode === 'rotation' && !mine ? t.tasks.turn(name) : name}
        </span>
      ) : (
        <span>{t.tasks.anyone}</span>
      )}
      {listName && <span>{listName}</span>}
      {task.note && <span>{t.tasks.hasNote}</span>}
    </span>
  );
}

interface Props extends MetaProps {
  gid: number;
  onTick: (task: Task) => void;
  /** A tap on the task: the sheet with what can be done with it. Without it, the task's page. */
  onOpen?: (task: Task) => void;
}

/** A task in a list: its leaf, what and who, and the round button that ticks it off. */
export function TaskRow({ task, gid, me, today, members, listName, onTick, onOpen }: Props) {
  const t = useT();
  const assignee = members.find((m) => m.user_id === task.assignee_id);
  const closed = task.status === 'closed';
  const forOther = assignee && task.assignee_id !== me ? assignee.display_name : null;
  const text = (
    <>
      <span className="title">{task.title}</span>
      <TaskMeta task={task} me={me} today={today} members={members} listName={listName} />
    </>
  );
  return (
    <li className={`task${closed ? ' done' : ''}`}>
      <DueLeaf task={task} />
      {onOpen ? (
        <button type="button" className="open-task" aria-haspopup="dialog" onClick={() => onOpen(task)}>
          {text}
        </button>
      ) : (
        <Link className="open-task" to={`/g/${gid}/tasks/${task.id}`}>
          {text}
        </Link>
      )}
      <button
        type="button"
        className="tick-button"
        aria-pressed={closed}
        aria-label={closed ? t.tasks.reopen(task.title) : forOther ? t.tasks.tickFor(task.title, forOther) : t.tasks.tick(task.title)}
        onClick={(event) => {
          if (!closed) sparks(event.currentTarget);
          onTick(task);
        }}
      >
        <CheckIcon />
      </button>
    </li>
  );
}
