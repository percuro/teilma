import { HistoryList } from '../components/HistoryList';
import { UndoIcon } from '../components/Icons';
import { useRestore } from '../hooks/useRestore';
import { useT } from '../i18n';

/** Everything that happened in the group; what was deleted comes back from here. */
export function HistoryPage() {
  const t = useT();
  const { restore, isPending } = useRestore();
  return (
    <>
      <h1>{t.history.title}</h1>
      <p>{t.history.intro}</p>
      <HistoryList
        action={(audit) => audit.restorable && (
          <button type="button" className="button small" onClick={() => restore(audit.entity_id)} disabled={isPending}>
            <UndoIcon /> {t.entry.restore}
          </button>
        )}
      />
    </>
  );
}
