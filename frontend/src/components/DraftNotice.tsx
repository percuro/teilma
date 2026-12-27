import { useNavigate } from 'react-router-dom';
import { errorText } from '../lib/api';
import { drafts, type Draft } from '../lib/drafts';
import { queuedError } from '../lib/outbox';
import { discardDraftPhotos } from '../lib/photo-outbox';
import { useGroupId } from '../hooks/useGroupData';
import { useT } from '../i18n';
import { useFeedback } from './feedback-context';

/** Top of a form opened from a draft: what it is and, if the server refused it, why. */
export function DraftNotice({ draft }: { draft: Draft }) {
  const o = useT().offline;
  const error = queuedError(draft);
  return (
    <div className={`notice${error ? ' error-box' : ''}`} role={error ? 'alert' : undefined}>
      <p className="m-0">{error ? o.refused(errorText(error)) : o.draftNotice}</p>
    </div>
  );
}

export function DiscardDraft({ draft }: { draft: Draft }) {
  const o = useT().offline;
  const gid = useGroupId();
  const navigate = useNavigate();
  const { toast, confirm } = useFeedback();
  const discard = async () => {
    if (!(await confirm(o.confirmDiscard, { confirmLabel: o.discard, danger: true }))) return;
    drafts.remove(draft.id);
    void discardDraftPhotos(draft.id);
    toast(o.discarded);
    void navigate(`/g/${gid}`, { replace: true });
  };
  return <button type="button" className="button danger" onClick={() => void discard()}>{o.discard}</button>;
}
