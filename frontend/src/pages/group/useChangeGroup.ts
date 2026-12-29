import { useQueryClient } from '@tanstack/react-query';
import { useFeedback } from '../../components/feedback-context';
import { useGroupMutation } from '../../hooks/useGroupData';
import { ME_KEY } from '../../hooks/useMe';
import { useT } from '../../i18n';
import type { DefaultSplit, Group } from '../../lib/types';

type Change = Partial<Pick<Group, 'name' | 'timezone' | 'currency' | 'simplify'>> & { default_split?: DefaultSplit | null };

/** The profile carries the names of the groups and "today": it is loaded again as well. */
export function useChangeGroup(onSaved?: () => void) {
  const queryClient = useQueryClient();
  const save = useGroupMutation<Change>('PATCH', () => '', (change) => change);
  const change = (body: Change) =>
    save.mutate(body, {
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: ME_KEY });
        onSaved?.();
      },
    });
  return { save, change };
}

export function useSavedAndDone(onDone: () => void) {
  const t = useT();
  const { toast } = useFeedback();
  return () => {
    toast(t.common.saved);
    onDone();
  };
}
