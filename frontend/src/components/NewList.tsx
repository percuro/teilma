import { useState, type FormEvent } from 'react';
import { useListActions } from '../hooks/useListActions';
import { useT } from '../i18n';
import { errorText } from '../lib/api';
import { Sheet } from './Sheet';

/** The sheet for a new list: its name. */
export function NewList({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { create } = useListActions();
  const [name, setName] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate(name.trim(), { onSuccess: onClose });
  };
  return (
    <Sheet name={t.lists.newListTitle} fields onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>{t.common.name}</span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoFocus />
        </label>
        {create.isError && <p className="error" role="alert">{errorText(create.error)}</p>}
        <div className="button-row">
          <button type="submit" className="button primary" disabled={!name.trim() || create.isPending}>
            {t.common.save}
          </button>
          <button type="button" className="button" onClick={onClose}>
            {t.common.cancel}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
