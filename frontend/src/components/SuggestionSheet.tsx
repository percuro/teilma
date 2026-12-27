import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { boardKey } from '../hooks/useBoard';
import { useGroupId } from '../hooks/useGroupData';
import { useT } from '../i18n';
import { apiFetch, errorText } from '../lib/api';
import { newKey } from '../lib/ids';
import { startDays, suggestionBody, SUGGESTION_GROUPS, SUGGESTIONS, type SuggestionKey } from '../lib/suggestions';
import type { Task, TaskList } from '../lib/types';
import { useFeedback } from './feedback-context';
import { Sheet } from './Sheet';

interface Props {
  /** The list they go to; none: a first list is made for them */
  listId: number | null;
  today: string;
  onClose: () => void;
}

/** Typical chores to choose from; what is chosen becomes ordinary tasks that repeat. */
export function SuggestionSheet({ listId, today, onClose }: Props) {
  const t = useT();
  const s = t.suggest;
  const gid = useGroupId();
  const queryClient = useQueryClient();
  const { toast } = useFeedback();
  const [chosen, setChosen] = useState<SuggestionKey[]>([]);
  // One key per suggestion: a second try after a lost answer adds nothing twice
  const keys = useRef(new Map<SuggestionKey, string>());
  const madeList = useRef<number | null>(null);
  const toggle = (key: SuggestionKey) => setChosen((now) => (now.includes(key) ? now.filter((other) => other !== key) : [...now, key]));

  const add = useMutation({
    mutationFn: async () => {
      const base = `/v1/groups/${gid}`;
      let target = listId ?? madeList.current;
      if (target === null) {
        const list = await apiFetch<TaskList>(`${base}/lists`, { method: 'POST', body: JSON.stringify({ name: s.listName }) });
        target = madeList.current = list.id;
      }
      // In the order they were chosen: that is the order the weekly ones are spread in
      const picked = chosen.map((key) => SUGGESTIONS.find((suggestion) => suggestion.key === key)!);
      const days = startDays(picked, today);
      for (const [index, suggestion] of picked.entries()) {
        if (!keys.current.has(suggestion.key)) keys.current.set(suggestion.key, newKey());
        await apiFetch<Task>(`${base}/tasks`, {
          method: 'POST',
          body: JSON.stringify(suggestionBody(suggestion, s.items[suggestion.key], target, days[index])),
          headers: { 'Idempotency-Key': keys.current.get(suggestion.key)! },
        });
      }
      return picked.length;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: boardKey(gid) }),
    onSuccess: (count) => {
      toast(s.added(count));
      onClose();
    },
  });

  return (
    <Sheet name={s.title} fields onClose={onClose}>
      <p className="hint mt-0">{s.intro}</p>
      {SUGGESTION_GROUPS.map((group) => (
        <div key={group} className="suggest-group">
          <h3 className="label" id={`suggest-${group}`}>{s.groups[group]}</h3>
          <div className="chips" role="group" aria-labelledby={`suggest-${group}`}>
            {SUGGESTIONS.filter((suggestion) => suggestion.group === group).map((suggestion) => (
              <button
                key={suggestion.key}
                type="button"
                className="chip suggestion"
                aria-pressed={chosen.includes(suggestion.key)}
                onClick={() => toggle(suggestion.key)}
              >
                <span>{s.items[suggestion.key]}</span>
                <span className="how-often">{s.rhythm(suggestion.freq, suggestion.interval)}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      {add.isError && (
        <p className="error" role="alert">
          {errorText(add.error)}
        </p>
      )}
      <div className="button-row sheet-foot stick">
        <button type="button" className="button primary" disabled={chosen.length === 0 || add.isPending} onClick={() => add.mutate()}>
          {s.add(chosen.length)}
        </button>
        <button type="button" className="button" onClick={onClose}>
          {t.common.cancel}
        </button>
      </div>
    </Sheet>
  );
}
