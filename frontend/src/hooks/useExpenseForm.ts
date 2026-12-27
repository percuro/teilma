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

export function useExpenseForm(initial: () => ExpenseFields, group: Group, kept?: KeptRate): ExpenseForm {
  const [start] = useState(initial);
  const [fields, setFields] = useState(start);
  const [tried, setTried] = useState(false);
  const same = kept && kept.currency === fields.currency && kept.date === fields.date ? kept : undefined;
  const rate = useRate(fields.currency, fields.date, !same && fields.currency !== group.currency && fields.rateBy === 'day');
  const day = same ?? rate.data;
  const reading = readExpense(fields, group.currency, day?.rate);
  return {
    fields,
    start,
    set: (change) => setFields((before) => ({ ...before, ...change })),
    reading,
    day,
    tried,
    finish: () => {
      setTried(true);
      if (reading.problem) document.getElementById(`field-${reading.problem.field}`)?.focus();
      return reading.body;
    },
  };
}
