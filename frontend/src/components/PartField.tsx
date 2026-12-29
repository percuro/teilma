import type { ReactNode } from 'react';

export function PartName({ name, mine }: { name: string; mine: boolean }) {
  return <span className={mine ? 'name mine' : 'name'}>{name}</span>;
}

interface PartFieldProps {
  name: string;
  mine: boolean;
  /** For screen readers: what the number is */
  label: string;
  unit: string;
  value: string;
  onChange: (text: string) => void;
  wrong: boolean;
  children?: ReactNode;
}

/** One person with a number to type. */
export function PartField({ name, mine, label, unit, value, onChange, wrong, children }: PartFieldProps) {
  return (
    <label className="part">
      <PartName name={name} mine={mine} />
      {children}
      <span className="with-unit">
        <input inputMode="decimal" autoComplete="off" aria-label={label} placeholder="0" value={value} aria-invalid={wrong} onChange={(e) => onChange(e.target.value)} />
        <span className="unit">{unit}</span>
      </span>
    </label>
  );
}
