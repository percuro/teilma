import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiFetch, errorText } from '../lib/api';
import type { Group } from '../lib/types';
import { ME_KEY } from '../hooks/useMe';
import { useSession } from '../hooks/useSession';
import { UsersIcon } from '../components/Icons';
import { SettingRow } from '../components/SettingRow';
import { useT } from '../i18n';

/** Every group of the person, and the way to a new one. */
export function StartPage() {
  const t = useT();
  const { groups } = useSession();
  return (
    <>
      <h1>{t.start.title}</h1>
      {groups.length === 0 ? (
        <p>{t.start.intro}</p>
      ) : (
        <ul className="group">
          {groups.map((group) => (
            <SettingRow key={group.id} icon={<UsersIcon />} title={group.name} to={`/g/${group.id}`} />
          ))}
        </ul>
      )}
      <section className="card" aria-labelledby="new-group">
        <h2 id="new-group" className="mt-0">{t.start.newGroup}</h2>
        <CreateGroup />
      </section>
    </>
  );
}

export function CreateGroup() {
  const t = useT();
  const [name, setName] = useState('');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: () => apiFetch<Group>('/v1/groups', { method: 'POST', body: JSON.stringify({ name }) }),
    onSuccess: (group) => {
      navigate(`/g/${group.id}/settings`);
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };
  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span>{t.start.groupName}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.start.groupNamePlaceholder} required maxLength={80} />
      </label>
      {create.isError && <p className="error" role="alert">{errorText(create.error)}</p>}
      <button type="submit" className="button primary" disabled={create.isPending}>{t.start.create}</button>
    </form>
  );
}
