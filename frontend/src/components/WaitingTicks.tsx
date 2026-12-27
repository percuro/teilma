import { useT } from '../i18n';
import { errorText } from '../lib/api';
import { removeTick, retryTick, tickError } from '../lib/task-outbox';
import type { useBoard } from '../hooks/useBoard';

/** Ticks still on this device, and those the server refused: taken over on purpose or discarded. */
export function WaitingTicks({ b }: { b: ReturnType<typeof useBoard> }) {
  const t = useT();
  if (!b.board) return null;
  const tasks = b.board.tasks;
  return (
    <>
      {b.waiting > 0 && (
        <p className="notice" role="status">
          {t.tasks.waiting(b.waiting)}
        </p>
      )}
      {b.refused.length > 0 && (
        <section className="notice error-box stack" aria-labelledby="refused-ticks">
          <h2 id="refused-ticks" className="mt-0">
            {t.tasks.refused}
          </h2>
          <p className="hint">{t.tasks.refusedHint}</p>
          <ul className="list">
            {b.refused.map((queued) => {
              const task = tasks.find((item) => item.id === queued.action.taskId);
              return (
                <li key={queued.id} className="row wrap">
                  <span className="main">
                    <span className="title">{task?.title ?? t.tasks.gone}</span>
                    <span className="meta">
                      {' '}
                      {queued.action.kind === 'skip' ? t.tasks.skipped : t.tasks.done} · {errorText(tickError(queued))}
                    </span>
                  </span>
                  {task && (
                    <button type="button" className="button small" onClick={() => retryTick(queued.id, task)}>
                      {t.tasks.takeOver}
                    </button>
                  )}
                  <button type="button" className="button small quiet" onClick={() => removeTick(queued.id)}>
                    {t.tasks.discard}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
