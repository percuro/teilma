import { useT } from '../i18n';

export function ExpensesPage() {
  const t = useT();
  return (
    <>
      <h1>{t.expenses.title}</h1>
      <p className="empty">{t.expenses.empty}</p>
    </>
  );
}
