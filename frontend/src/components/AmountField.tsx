import { useId, type ReactNode } from 'react';
import { readAmount } from '../lib/money';
import { decimalsOf } from '../lib/split';
import { useT } from '../i18n';

interface AmountFieldProps {
  id?: string;
  label: string;
  value: string;
  onChange: (text: string) => void;
  currency: string;
  hint?: ReactNode;
  /** Said once someone tried to save */
  error?: string | null;
}

/** An amount as people type it; what is no amount is said below the field right away. */
export function AmountField({ id, label, value, onChange, currency, hint, error }: AmountFieldProps) {
  const t = useT();
  const own = useId();
  const field = id ?? own;
  const wrong = value.trim() !== '' && readAmount(value, decimalsOf(currency)) === null;
  const problem = wrong ? t.money.invalid : error;
  return (
    <div className="field">
      <label htmlFor={field}>{label}</label>
      <span className="with-unit">
        <input
          id={field} inputMode="decimal" autoComplete="off" value={value} placeholder="0"
          aria-invalid={!!problem} aria-describedby={problem || hint ? `${field}-note` : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        <span className="unit">{currency}</span>
      </span>
      {problem ? <span className="error" id={`${field}-note`}>{problem}</span> : hint && <span className="hint" id={`${field}-note`}>{hint}</span>}
    </div>
  );
}
