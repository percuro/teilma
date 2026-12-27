import { useT } from '../i18n';

/** Someone else saved the same thing meanwhile: nothing is overwritten, one starts again from what stands there. */
export function Conflict({ onReload }: { onReload: () => void }) {
  const t = useT();
  return (
    <div className="notice error-box" role="alert">
      <p className="m-0">{t.errors.changed_meanwhile({})}</p>
      <button type="button" className="button" onClick={onReload}>{t.form.reload}</button>
    </div>
  );
}
