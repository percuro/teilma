import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useGroupId } from '../hooks/useGroupData';
import { useListActions } from '../hooks/useListActions';
import { useT } from '../i18n';
import { errorText } from '../lib/api';
import type { TaskList } from '../lib/types';
import { useFeedback } from './feedback-context';
import { Sheet } from './Sheet';

/** The sheet of a list: its name, its place among the lists, archive and delete. */
export function EditList({ list, lists, onClose }: { list: TaskList; lists: TaskList[]; onClose: () => void }) {
  const t = useT();
  const gid = useGroupId();
  const navigate = useNavigate();
  const { confirm, toast } = useFeedback();
  const { update, order, remove } = useListActions();
  const [name, setName] = useState(list.name);
  const ids = lists.map((item) => item.id);
  const at = ids.indexOf(list.id);
  const error = update.error ?? order.error ?? remove.error;

  const save = (event: FormEvent) => {
    event.preventDefault();
    update.mutate({ list, name: name.trim() }, { onSuccess: () => { toast(t.common.saved); onClose(); } });
  };
  const move = (step: -1 | 1) => {
    const next = [...ids];
    [next[at], next[at + step]] = [next[at + step], next[at]];
    order.mutate(next);
  };
  const drop = async () => {
    if (!(await confirm(t.lists.deleteConfirm(list.name), { danger: true, confirmLabel: t.lists.deleteList }))) return;
    remove.mutate(list, { onSuccess: () => { toast(t.common.deleted); navigate(`/g/${gid}/lists`); } });
  };

  return (
    <Sheet name={t.lists.edit} fields onClose={onClose}>
      <form className="form" onSubmit={save}>
        <label className="field">
          <span>{t.common.name}</span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
        </label>
        <div className="button-row">
          <button type="submit" className="button primary" disabled={!name.trim() || name.trim() === list.name || update.isPending}>
            {t.common.save}
          </button>
          <button type="button" className="button" onClick={onClose}>
            {t.common.close}
          </button>
        </div>
      </form>
      <div className="button-row">
        <button type="button" className="button small" disabled={at <= 0 || order.isPending} onClick={() => move(-1)}>
          {t.lists.moveUp}
        </button>
        <button type="button" className="button small" disabled={at >= ids.length - 1 || order.isPending} onClick={() => move(1)}>
          {t.lists.moveDown}
        </button>
        <button type="button" className="button small" disabled={update.isPending} onClick={() => update.mutate({ list, archived: !list.archived }, { onSuccess: onClose })}>
          {list.archived ? t.lists.unarchive : t.lists.archive}
        </button>
        <button type="button" className="button small danger" disabled={remove.isPending} onClick={() => void drop()}>
          {t.lists.deleteList}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {errorText(error)}
        </p>
      )}
    </Sheet>
  );
}
