import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useFormat } from '../hooks/useFormat';
import { useGroupId } from '../hooks/useGroupData';
import { pauseDays, usePause } from '../hooks/usePause';
import { useT } from '../i18n';
import { errorText } from '../lib/api';
import { addDays } from '../lib/dates';
import type { Task } from '../lib/types';

/**
 * In the sheet of a task: pause it for a while, or end its pause. A task that rests because
 * people are away says so and leads to the absences, where that is changed.
 */
export function PauseControls({ task, today, onDone }: { task: Task; today: string; onDone: () => void }) {
  const t = useT();
  const f = t.task;
  const gid = useGroupId();
  const format = useFormat();
  const pause = usePause(task, onDone);
  const [picking, setPicking] = useState(false);
  const [day, setDay] = useState('');
  const paused = task.resume_on !== null && task.resume_on > today;
  const away = task.rest && task.rest.why !== 'task' ? task.rest : null;

  return (
    <>
      <h3 className="label mt-1">{f.pause}</h3>
      {away && (
        <p className="rest-line">
          {f.resting[away.why === 'household' ? 'household' : 'away'](format.long(away.back_on))}{' '}
          <Link to={`/g/${gid}/household#away`}>{f.absences}</Link>
        </p>
      )}
      {paused ? (
        <div className="repeat-row">
          <p className="rest-line grow">{f.pausedUntil(format.long(task.resume_on!))}</p>
          <button type="button" className="button" disabled={pause.isPending} onClick={() => pause.mutate(null)}>
            {f.resume}
          </button>
        </div>
      ) : (
        <>
          <div className="chips" role="group" aria-label={f.pause}>
            {pauseDays(today).map((choice) => (
              <button key={choice.key} type="button" className="chip" disabled={pause.isPending} onClick={() => pause.mutate(choice.day)}>
                {f.pauseFor[choice.key]}
              </button>
            ))}
            <button type="button" className="chip" aria-expanded={picking} onClick={() => setPicking(!picking)}>
              {f.pauseOther}
            </button>
          </div>
          {picking && (
            <form
              className="repeat-row ends"
              onSubmit={(event) => {
                event.preventDefault();
                if (day) pause.mutate(day);
              }}
            >
              <label className="field grow">
                <span>{f.resumeOn}</span>
                <input type="date" value={day} min={addDays(today, 1)} onChange={(e) => setDay(e.target.value)} />
              </label>
              <button type="submit" className="button" disabled={!day || pause.isPending}>
                {f.pause}
              </button>
            </form>
          )}
          <p className="hint">{f.pauseHint}</p>
        </>
      )}
      {pause.isError && (
        <p className="error" role="alert">
          {errorText(pause.error)}
        </p>
      )}
    </>
  );
}
