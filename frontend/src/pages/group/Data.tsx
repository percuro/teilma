import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useFeedback } from '../../components/feedback-context';
import { ME_KEY } from '../../hooks/useMe';
import { useT } from '../../i18n';
import { apiFetch, errorText } from '../../lib/api';
import type { Group } from '../../lib/types';

export function DeleteGroup({ group }: { group: Group }) {
  const g = useT().group;
  const { toast } = useFeedback();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  // Not useGroupMutation: refetching the deleted group would flash "not found"
  const remove = useMutation({
    mutationFn: () => apiFetch<void>(`/v1/groups/${group.id}`, { method: 'DELETE', body: JSON.stringify({ name }) }),
    onSuccess: async () => {
      toast(g.deleted);
      navigate('/', { replace: true });
      queryClient.removeQueries({ queryKey: ['group', group.id] });
      await queryClient.invalidateQueries({ queryKey: ME_KEY });
    },
  });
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
