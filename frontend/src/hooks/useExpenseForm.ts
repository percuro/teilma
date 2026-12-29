import { useState } from 'react';
import type { ExpenseFields, Reading } from '../lib/expense';
import { readExpense } from '../lib/expense';
import type { ExpenseBody, Group } from '../lib/types';
import { useRate } from './useGroupData';

/** The rate an expense was saved with: it stays as long as currency and day do. */
export interface KeptRate {
  currency: string;
  date: string;
  rate: string;
  rate_date: string | null;
}

export interface ExpenseForm {
  fields: ExpenseFields;
  /** What it started from */
  start: ExpenseFields;
  set: (change: Partial<ExpenseFields>) => void;
  reading: Reading;
  /** The rate of the day: undefined while unknown, `rate` null if there is none */
  day: { rate: string | null; rate_date: string | null } | undefined;
  /** Someone tried to save: from now on the fields say what is missing */
  tried: boolean;
  /** The body to save, or null: then the field with the first problem gets the focus */
  finish: () => ExpenseBody | null;
}

/** Takes somebody to a field, also to one in a closed part of the form. */
function reveal(id: string) {
  const field = document.getElementById(id);
  for (let part = field?.closest('details'); part; part = part.parentElement?.closest('details')) part.open = true;
  field?.focus();
}

interface ExpenseFormOptions {
  kept?: KeptRate;
  /**
   * How a new expense is divided until somebody chooses otherwise. The group may come from the last visit at
   * first: what changed meanwhile on another device holds as soon as it is here.
   */
  usual?: Pick<ExpenseFields, 'method' | 'people' | 'values'>;
}

export function useExpenseForm(initial: () => ExpenseFields, group: Group, { kept, usual }: ExpenseFormOptions = {}): ExpenseForm {
  const [start] = useState(initial);
  const [typed, setTyped] = useState(start);
  const [divided, setDivided] = useState(false);
  const fields = usual && !divided ? { ...typed, method: usual.method, people: usual.people, values: usual.values } : typed;
  const [tried, setTried] = useState(false);
  const same = kept && kept.currency === fields.currency && kept.date === fields.date ? kept : undefined;
  const rate = useRate(fields.currency, fields.date, !same && fields.currency !== group.currency && fields.rateBy === 'day');
  const day = same ?? rate.data;
  const reading = readExpense(fields, group.currency, day?.rate);
  return {
    fields,
    start,
    set: (change) => {
      if ('method' in change || 'people' in change || 'values' in change) {
        // From here on what is on the screen holds, and not what it started from
        setDivided(true);
        setTyped((before) => ({ ...before, method: fields.method, people: fields.people, values: fields.values, ...change }));
      } else setTyped((before) => ({ ...before, ...change }));
    },
    reading,
    day,
    tried,
    finish: () => {
      setTried(true);
      if (reading.problem) reveal(`field-${reading.problem.field}`);
      return reading.body;
    },
  };
}
