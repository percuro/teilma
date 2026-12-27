import { useT } from '../i18n';
import type { useTicking } from '../hooks/useTicking';
import type { Member } from '../lib/types';
import { Avatar } from './Avatar';
import { Sheet } from './Sheet';

/** For whom a tick counts: a child, when a parent ticks it off for them, or whoever really did it. */
export function CreditSheet({ ticking, members, me }: { ticking: ReturnType<typeof useTicking>; members: Member[]; me: number }) {
  const t = useT();
  const question = ticking.question;
  if (!question) return null;
  return (
    <Sheet name={t.tasks.whoCounts} fields onClose={ticking.close}>
      <p className="hint mt-0">{question.task.title}</p>
      <ul className="list card">
        {members
          .filter((m) => m.active)
          .map((m) => (
            <li key={m.user_id}>
              <button type="button" className="list-link" onClick={() => ticking.credit(question, m.user_id)}>
                <span className="who title">
                  <Avatar member={m} me={m.user_id === me} />
                  {m.display_name}
                </span>
              </button>
            </li>
          ))}
      </ul>
      <p className="hint">{t.tasks.whoCountsHint}</p>
      <div className="button-row">
        <button type="button" className="button" onClick={ticking.close}>
          {t.common.cancel}
        </button>
      </div>
    </Sheet>
  );
}
