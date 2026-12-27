import { useT } from '../i18n';

export function HistoryPage() {
  const t = useT();
  return (
    <>
      <h1>{t.history.title}</h1>
      <p className="empty">{t.history.empty}</p>
    </>
  );
}
