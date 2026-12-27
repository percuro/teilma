import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { useBoard } from '../hooks/useBoard';
import { useGroupId } from '../hooks/useGroupData';
import { postponeDays, usePostpone } from '../hooks/usePostpone';
import { useSession } from '../hooks/useSession';
import type { useTicking } from '../hooks/useTicking';
import { useT } from '../i18n';
import { errorText } from '../lib/api';
import type { Task } from '../lib/types';
import { DueLeaf } from './DueLeaf';
import { Note } from './Note';
import { PauseControls } from './PauseControls';
import { Sheet } from './Sheet';
import { TaskMeta } from './TaskRow';

type BoardState = ReturnType<typeof useBoard>;
type Ticking = ReturnType<typeof useTicking>;

/**
 * The sheet a tap on a task opens: its note, and what is done with a task most often (done,
 * for someone else, another day, skip) one tap away. Changing the task itself is its page.
 */
export function TaskSheet({ task, b, ticking, onClose }: { task: Task; b: BoardState; ticking: Ticking; onClose: () => void }) {
  const t = useT();
  const f = t.task;
  const gid = useGroupId();
  const me = useSession();
  const today = b.today;
  const postpone = usePostpone(task, today, onClose);
  const [day, setDay] = useState('');
  const closed = task.status === 'closed';
  const recurring = task.rule.freq !== 'once';
  /** Close first: the toast, or the question for whom it counts, follows on the page. */
  const act = (action: () => void) => () => {
    onClose();
    action();
  };

  return (
    <Sheet name={task.title} fields onClose={onClose}>
      <div className="task facts">
        <DueLeaf task={task} />
        <TaskMeta task={{ ...task, note: null }} me={me.id} today={today} members={b.members} />
      </div>
      {task.note && <Note text={task.note} />}
      {closed ? (
        <div className="button-row">
          <button type="button" className="button primary" onClick={act(() => ticking.toggle(task))}>
            {f.reopen}
          </button>
        </div>
      ) : (
        <>
          <div className="button-row main-action">
            <button type="button" className="button primary" onClick={act(() => ticking.done(task))}>
              {t.tasks.done}
            </button>
          </div>
          <div className="button-row">
            <button type="button" className="button" onClick={act(() => ticking.ask({ task }))}>
              {f.forSomeone}
            </button>
            {recurring && (
              <button type="button" className="button" onClick={act(() => ticking.skip(task))}>
                {f.skip}
              </button>
            )}
          </div>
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
              if (day) postpone.mutate(day);
            }}
          >
            <label className="field grow">
              <span className="sr-only">{f.postponeTo}</span>
              <input type="date" value={day} min={today} onChange={(e) => setDay(e.target.value)} />
            </label>
            <button type="submit" className="button" disabled={!day || postpone.isPending}>
              {f.postpone}
            </button>
          </form>
          {recurring && <p className="hint">{f.postponeHint}</p>}
          {postpone.isError && (
            <p className="error" role="alert">
              {errorText(postpone.error)}
            </p>
          )}
          {task.stored_due_on && <PauseControls task={task} today={today} onDone={onClose} />}
        </>
      )}
      <div className="button-row sheet-foot">
        <Link className="button small" to={`/g/${gid}/tasks/${task.id}`}>
          {f.edit}
        </Link>
        <Link className="button small" to={`/g/${gid}/tasks/new?copy=${task.id}`}>
          {f.copy}
        </Link>
        <button type="button" className="button small quiet" onClick={onClose}>
          {t.common.close}
        </button>
      </div>
    </Sheet>
  );
}
