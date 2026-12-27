import { useRef, useState, type FormEvent } from 'react';
import type { useBoard } from '../hooks/useBoard';
import { useGroupId } from '../hooks/useGroupData';
import { useListActions } from '../hooks/useListActions';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { errorText } from '../lib/api';
import { addDays } from '../lib/dates';
import { newKey } from '../lib/ids';
import { readQuickList, writeQuickList } from '../lib/storage';
import { useFeedback } from './feedback-context';

type When = 'today' | 'tomorrow' | 'someday';
const WHEN: When[] = ['today', 'tomorrow', 'someday'];

/**
 * One line on "Today": type, Enter, and the task is there, for today and for oneself. The
 * choices (another day, anyone, another list) only show once something is typed.
 */
export function QuickAdd({ b }: { b: ReturnType<typeof useBoard> }) {
  const t = useT();
  const q = t.today.quick;
  const gid = useGroupId();
  const me = useSession();
  const { toast } = useFeedback();
  const { quickAdd } = useListActions();
  const lists = (b.board?.lists ?? []).filter((list) => !list.archived);
  const [title, setTitle] = useState('');
  const [when, setWhen] = useState<When>('today');
  const [mine, setMine] = useState(true);
  const [chosenList, setChosenList] = useState<number | null>(() => readQuickList(gid));
  // One key per line typed: Enter pressed again after a lost answer adds it once
  const key = useRef(newKey());
  if (lists.length === 0) return null;
  const listId = lists.some((list) => list.id === chosenList) ? chosenList! : lists[0].id;
  const text = title.trim();

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!text) return;
    const dueOn = when === 'someday' ? null : addDays(b.today, when === 'tomorrow' ? 1 : 0);
    quickAdd.mutate(
      { listId, title: text, key: key.current, dueOn, assigneeId: mine ? me.id : null },
      {
        onSuccess: () => {
          key.current = newKey();
          setTitle('');
          setWhen('today');
          setMine(true);
          writeQuickList(gid, listId);
          toast(t.lists.added(text));
        },
      },
    );
  };

  return (
    <form className="quick-add-form" onSubmit={add}>
      <div className="quick-add">
        <label className="sr-only" htmlFor="quick-add">
          {q.label}
        </label>
        <input
          id="quick-add"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={q.placeholder}
          maxLength={120}
          autoComplete="off"
          enterKeyHint="enter"
        />
        <button type="submit" className="button primary" disabled={!text || quickAdd.isPending}>
          {t.lists.add}
        </button>
      </div>
      {text && (
        <div className="quick-options">
          <div className="chips" role="group" aria-label={q.when}>
            {WHEN.map((value) => (
              <button key={value} type="button" className="chip" aria-pressed={when === value} onClick={() => setWhen(value)}>
                {q[value]}
              </button>
            ))}
          </div>
          <div className="chips" role="group" aria-label={q.who}>
            <button type="button" className="chip" aria-pressed={mine} onClick={() => setMine(true)}>
              {q.me}
            </button>
            <button type="button" className="chip" aria-pressed={!mine} onClick={() => setMine(false)}>
              {q.anyone}
            </button>
          </div>
          {lists.length > 1 && (
            <label className="field">
              <span className="sr-only">{t.task.list}</span>
              <select value={listId} onChange={(e) => setChosenList(Number(e.target.value))}>
                {lists.map((list) => (
                  <option key={list.id} value={list.id}>{list.name}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {quickAdd.isError && (
        <p className="error" role="alert">
          {errorText(quickAdd.error)}
        </p>
      )}
    </form>
  );
}
