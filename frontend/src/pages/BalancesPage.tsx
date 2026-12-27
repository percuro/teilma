import { useT } from '../i18n';

export function BalancesPage() {
  const t = useT();
  return (
    <>
      <h1>{t.balances.title}</h1>
      <p className="empty">{t.balances.empty}</p>
    </>
  );
}
