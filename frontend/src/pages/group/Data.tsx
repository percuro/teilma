import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useFeedback } from '../../components/feedback-context';
import { ME_KEY } from '../../hooks/useMe';
import { useMeta } from '../../hooks/useMeta';
import { useI18n, useT } from '../../i18n';
import { apiFetch, apiUrl, errorText } from '../../lib/api';
import type { Group } from '../../lib/types';

/** The group to take along: for a spreadsheet, complete for other programs, and the photos. */
export function Downloads({ group }: { group: Group }) {
  const { t, lang } = useI18n();
  const g = t.group;
  const photos = useMeta().data?.receipts ?? false;
  const file = (name: string, label: string) => <a className="button wide" href={apiUrl(`/v1/groups/${group.id}/${name}`)} download>{label}</a>;
  return (
    <div className="form">
      {file(`export.csv?lang=${lang}`, g.exportCsv)}
      {file('export.json', g.exportAll)}
      {photos && file('receipts.zip', g.exportReceipts)}
    </div>
  );
}

/** What ends the group for this person. Not useGroupMutation: refetching the group would flash "not found". */
function useGoodbye<T>(group: Group, message: string, mutationFn: (value: T) => Promise<void>) {
  const { toast } = useFeedback();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: async () => {
      toast(message);
      navigate('/', { replace: true });
      queryClient.removeQueries({ queryKey: ['group', group.id] });
      await queryClient.invalidateQueries({ queryKey: ME_KEY });
    },
  });
}

/** For whoever is signed in; only with nothing open, and never the last admin. */
export function LeaveGroup({ group }: { group: Group }) {
  const g = useT().group;
  const leave = useGoodbye<void>(group, g.leaveDone, () => apiFetch<void>(`/v1/groups/${group.id}/leave`, { method: 'POST' }));
  return (
    <div className="form">
      {leave.isError && <p className="error m-0" role="alert">{errorText(leave.error)}</p>}
      <button type="button" className="button primary danger" disabled={leave.isPending} onClick={() => leave.mutate()}>
        {g.leaveSubmit}
      </button>
    </div>
  );
}

export function DeleteGroup({ group }: { group: Group }) {
  const g = useT().group;
  const [name, setName] = useState('');
  const remove = useGoodbye<void>(group, g.deleted, () => apiFetch<void>(`/v1/groups/${group.id}`, { method: 'DELETE', body: JSON.stringify({ name }) }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    remove.mutate();
  };
  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span>{g.deleteConfirmName(group.name)}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" />
      </label>
      {remove.isError && <p className="error m-0" role="alert">{errorText(remove.error)}</p>}
      <button type="submit" className="button primary danger" disabled={remove.isPending || name.trim() !== group.name.trim()}>
        {g.deleteSubmit}
      </button>
    </form>
  );
}
