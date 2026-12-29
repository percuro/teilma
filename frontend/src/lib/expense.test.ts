import { describe, expect, it } from 'vitest';
import { bodyOf, categoryOf, effectOn, fieldsOf, isInvolved, isUsual, newExpense, readExpense, saysTheSame, spreadRest, type ExpenseFields } from './expense';
import { writeAmount } from './money';
import type { Entry } from './types';

const DAY = '2026-11-24';
const fields = (change: Partial<ExpenseFields> = {}): ExpenseFields => ({
  ...newExpense(1, [1, 2, 3], 'EUR', DAY), title: 'Pizza', amount: '10', ...change,
});
const read = (change: Partial<ExpenseFields> = {}, dayRate?: string | null) => readExpense(fields(change), 'EUR', dayRate);
const none = { amounts: {}, percent: {}, shares: {} };

describe('reading an expense', () => {
  it('divides equally among everyone, the odd cent by the day', () => {
    const { body, problem, shares, total } = read();
    expect(problem).toBeNull();
    expect(total).toBe(1000);
    // The worked example of docs/calculation.md
    expect([...shares]).toEqual([[1, 333], [2, 334], [3, 333]]);
    expect(body).toEqual({
      title: 'Pizza', note: null, category: 'other', amount_cents: 1000, currency: 'EUR', method: 'equal',
      payers: [{ user_id: 1, amount_cents: 1000 }], shares: [{ user_id: 1 }, { user_id: 2 }, { user_id: 3 }],
    });
  });

  it('says what is missing, the amount first', () => {
    expect(read({ amount: '', title: '' }).problem).toEqual({ field: 'amount', code: 'missing' });
    expect(read({ amount: 'x' }).problem).toEqual({ field: 'amount', code: 'invalid' });
    expect(read({ amount: '0' }).problem).toEqual({ field: 'amount', code: 'invalid' });
    expect(read({ title: '  ' }).problem).toEqual({ field: 'title', code: 'missing' });
    expect(read({ people: [] }).problem).toEqual({ field: 'people', code: 'missing' });
    expect(read({ people: [] }).body).toBeNull();
  });

  it('counts what is still to be divided', () => {
    const amounts = (values: Record<number, string>) => read({ method: 'amounts', values: { ...none, amounts: values } });
    expect(amounts({ 1: '4', 2: '2,50', 3: '' }).problem).toEqual({ field: 'values', code: 'open', left: 350 });
    expect(amounts({ 1: '12' }).problem).toEqual({ field: 'values', code: 'open', left: -200 });
    expect(amounts({ 1: '4', 2: 'x' }).problem).toEqual({ field: 'values', code: 'invalid' });
    expect(amounts({ 1: '4', 2: '6', 3: '0' }).body?.shares).toEqual([{ user_id: 1, value: 400 }, { user_id: 2, value: 600 }]);
    const percent = read({ method: 'percent', values: { ...none, percent: { 1: '33,5', 2: '66' } } });
    expect(percent.problem).toEqual({ field: 'values', code: 'open', left: 50 });
    const shares = read({ method: 'shares', values: { ...none, shares: { 1: '1', 2: '1,5' } } });
    expect([...shares.shares]).toEqual([[1, 400], [2, 600]]);
  });

  it('takes several payers whose amounts add up', () => {
    expect(read({ payer: null, paid: { 1: '4' } }).problem).toEqual({ field: 'payers', code: 'open', left: 600 });
    expect(read({ payer: null, paid: { 1: '4', 2: '6', 3: '' } }).body?.payers).toEqual([
      { user_id: 1, amount_cents: 400 }, { user_id: 2, amount_cents: 600 },
    ]);
  });
});

describe('another currency', () => {
  it('uses the rate of the day, and lets the server find it when it is not known', () => {
    const known = read({ currency: 'CHF' }, '1.0843');
    expect([known.total, known.currency, known.body?.rate]).toEqual([1084, 'EUR', undefined]);
    const offline = read({ currency: 'CHF' }, undefined);
    expect([offline.total, offline.currency]).toEqual([null, 'CHF']);
    expect(offline.body).not.toBeNull();
    expect([...offline.shares.values()].reduce((a, b) => a + b)).toBe(1000);
  });

  it('asks for a rate where there is none', () => {
    expect(read({ currency: 'KWD' }, null).problem).toEqual({ field: 'rate', code: 'missing' });
    const typed = read({ currency: 'KWD', rateBy: 'rate', rate: '3,05' }, null);
    expect([typed.total, typed.body?.rate, typed.body?.amount_cents]).toEqual([3050, '3.05', 10_000]);
  });

  it('takes the total as it was charged', () => {
    const { body, total } = read({ currency: 'USD', rateBy: 'total', total: '9,21' }, '0.9');
    expect([total, body?.total_cents, body?.rate]).toEqual([921, 921, undefined]);
    expect(read({ currency: 'USD', rateBy: 'total' }).problem).toEqual({ field: 'total', code: 'missing' });
  });
});

const entry: Entry = {
  id: 9, kind: 'expense', date: DAY, title: 'Pizza', note: null, category: 'eating_out', amount_cents: 1000, currency: 'CHF',
  rate: '1.0843', rate_source: 'manual', rate_date: null, total_cents: 1084, method: 'percent',
  payers: [{ user_id: 1, amount_cents: 1000, total_cents: 1084 }],
  shares: [{ user_id: 1, value: 2500, total_cents: 271 }, { user_id: 2, value: 7500, total_cents: 813 }],
  receipts: [], version: 1, recurring_id: null, source: null, created_by: 1, created_at: '', updated_at: null, deleted_at: null, deleted_by: null,
};

describe('a saved expense', () => {
  it('fills the fields and reads the same again', () => {
    for (const lang of ['de', 'en'] as const) {
      const again = fieldsOf(bodyOf(entry), entry.date, 'EUR', lang);
      expect(readExpense(again, 'EUR').body).toEqual(bodyOf(entry));
    }
    const several = { ...bodyOf(entry), payers: [{ user_id: 1, amount_cents: 1 }, { user_id: 2, amount_cents: 999 }] };
    expect(readExpense(fieldsOf(several, DAY, 'EUR', 'de'), 'EUR').body).toEqual(several);
  });

  it('knows whether it says the same as what was typed', () => {
    const body = bodyOf(entry);
    expect(saysTheSame(entry, { ...body, note: '', title: 'Pizza ', shares: [...body.shares].reverse() }, DAY)).toBe(true);
    expect(saysTheSame(entry, { ...body, amount_cents: 1001 }, DAY)).toBe(false);
    expect(saysTheSame(entry, body, '2026-11-25')).toBe(false);
    expect(saysTheSame(entry, { ...body, rate: undefined }, DAY)).toBe(false);
  });

  it('says what is left even while something else is missing', () => {
    const start = { ...newExpense(1, [1, 2], 'EUR', '2026-12-27'), amount: '10', method: 'amounts' as const };
    const typed = readExpense({ ...start, values: { ...start.values, amounts: { 1: '4' } } }, 'EUR');
    expect(typed.problem).toEqual({ field: 'title', code: 'missing' });
    expect(typed.open).toEqual({ payers: 0, values: 600 });
    expect(readExpense({ ...start, payer: null, paid: { 1: '12' } }, 'EUR').open.payers).toBe(-200);
    // Without an amount there is nothing to be left of it
    expect(readExpense({ ...start, amount: '', values: { ...start.values, amounts: { 1: '4' } } }, 'EUR').open.values).toBe(0);
    expect(readExpense({ ...start, amount: '', method: 'percent', values: { ...start.values, percent: { 1: '40' } } }, 'EUR').open.values).toBe(6000);
  });

  it('knows what it changes for a person', () => {
    expect([effectOn(entry, 1), effectOn(entry, 2), effectOn(entry, 3)]).toEqual([813, -813, 0]);
    expect([isInvolved(entry, 2), isInvolved(entry, 3)]).toEqual([true, false]);
  });
});

describe('the usual split of a group', () => {
  const usual = { method: 'percent' as const, shares: [{ user_id: 1, value: 6250 }, { user_id: 2, value: 3750 }, { user_id: 3, value: 0 }] };

  it('stands in a new expense, without who usually has no part', () => {
    const start = { ...newExpense(1, [1, 2, 3], 'EUR', DAY, usual, 'de'), title: 'Miete', amount: '1000' };
    expect(start.values.percent).toEqual({ 1: '62,5', 2: '37,5' });
    expect(readExpense(start, 'EUR').body).toMatchObject({ method: 'percent', shares: [{ user_id: 1, value: 6250 }, { user_id: 2, value: 3750 }] });
    expect(isUsual(start, usual)).toBe(true);
  });

  it('is told from any other', () => {
    const start = newExpense(1, [1, 2, 3], 'EUR', DAY, usual, 'en');
    expect(isUsual({ ...start, values: { ...none, percent: { 1: '62.5', 2: '37.5', 3: '0' } } }, usual)).toBe(true);
    expect(isUsual({ ...start, values: { ...none, percent: { 1: '60', 2: '40' } } }, usual)).toBe(false);
    expect(isUsual({ ...start, values: { ...none, percent: { 1: '62.5', 2: 'x' } } }, usual)).toBe(false);
    expect(isUsual({ ...start, method: 'equal' }, usual)).toBe(false);
  });
});

it('finds the category of the last expense with the same title', () => {
  const of = (title: string, category: string, kind: 'expense' | 'payment' = 'expense') => ({ title, category, kind });
  const entries = [of('Billa', 'groceries'), of('billa', 'other'), of('', 'gifts', 'payment')];
  expect(categoryOf(' BILLA ', entries)).toBe('groceries');
  expect(categoryOf('Bill', entries)).toBeNull();
  expect(categoryOf('', entries)).toBeNull();
});

it('spreads the rest among those without a value', () => {
  const write = (value: number) => writeAmount(value, 'de');
  expect(spreadRest(501, { 1: '4,99', 2: ' ' }, [1, 2, 3], write, DAY)).toEqual({ 1: '4,99', 2: '2,50', 3: '2,51' });
  expect(spreadRest(-5, { 1: '1' }, [1, 2], write, DAY)).toEqual({ 1: '1' });
  expect(spreadRest(5, { 1: '1' }, [1], write, DAY)).toEqual({ 1: '1' });
});
