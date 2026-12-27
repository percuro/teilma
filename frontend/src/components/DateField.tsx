import { useT } from '../i18n';
import { addDays, todayIn } from '../lib/dates';

interface DateFieldProps {
  value: string;
  /** Of the group: which day is "today" there */
  zone: string;
  onChange: (day: string) => void;
}

/** The day of an entry: any since 2000, tomorrow at the latest (what the server accepts). */
export function DateField({ value, zone, onChange }: DateFieldProps) {
  const t = useT();
  return (
    <label className="field">
      <span>{t.form.date}</span>
      <input type="date" required value={value} min="2000-01-01" max={addDays(todayIn(zone), 1)} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
