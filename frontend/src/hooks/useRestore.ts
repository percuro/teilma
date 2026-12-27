import { useFeedback } from '../components/feedback-context';
import { useT } from '../i18n';
import { errorText } from '../lib/api';
import type { Entry } from '../lib/types';
import { useGroupMutation } from './useGroupData';

/** Bring back something deleted: it counts again as if it had never been away. */
export function useRestore() {
  const t = useT();
  const { toast } = useFeedback();
  const restore = useGroupMutation<number, Entry>('POST', (id) => `/entries/${id}/restore`);
  return {
    isPending: restore.isPending,
    // The button is gone as soon as the entry is back
    restore: (id: number) =>
      void restore.mutateAsync(id).then(() => toast(t.entry.restored), (error: unknown) => toast(errorText(error))),
  };
}
