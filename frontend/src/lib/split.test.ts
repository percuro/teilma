import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { apportion, convert, dayNumber, decimalsOf, divide, GROUP_CURRENCIES, readRate } from './split';
import type { Method } from './types';

interface Case {
  name: string;
  group_currency: string;
  date: string;
  currency: string;
  amount: number;
  rate: string | null;
  entered_total: number | null;
  payers: { id: number; amount: number }[];
  method: Method;
  shares: { id: number; value: number | null }[];
  expected: { total: number; payers: Record<string, number>; shares: Record<string, number> };
}

const cases = JSON.parse(readFileSync('../backend/tests/fixtures/split_cases.json', 'utf8')) as Case[];
const byText = (parts: Map<number, number>) => Object.fromEntries([...parts].map(([id, cents]) => [String(id), cents]));

describe('dividing an expense', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const total = c.entered_total ?? (c.rate ? convert(c.amount, c.currency, c.rate, c.group_currency) : c.amount);
    expect(total).toBe(c.expected.total);
    expect(byText(divide(total, new Map(c.payers.map((p) => [p.id, p.amount])), c.date))).toEqual(c.expected.payers);
    expect(byText(divide(total, new Map(c.shares.map((s) => [s.id, s.value ?? 1])), c.date))).toEqual(c.expected.shares);
  });

  it('knows more than a handful of cases', () => expect(cases.length).toBeGreaterThan(40));

  it('counts days like the server', () => {
    expect(dayNumber('0001-01-01')).toBeLessThan(dayNumber('1970-01-01'));
    expect(dayNumber('1970-01-01')).toBe(719_163);
    expect(dayNumber('2026-11-24')).toBe(739_944);
  });

  it('stays exact where floating point does not', () => {
    const parts = apportion(10 ** 11, [10 ** 12 - 1, 10 ** 12 - 3, 7]);
    expect(parts.reduce((sum, part) => sum + part, 0)).toBe(10 ** 11);
  });

  it('refuses weights that are not above 0', () => expect(() => apportion(100, [1, 0])).toThrow());
});

describe('rates and currencies', () => {
  it('reads a rate with a comma or a point', () => {
    expect(readRate('0,9412')).toBe('0.9412');
    expect(readRate(' 25.31 ')).toBe('25.31');
    for (const text of ['', '0', '-1', 'abc', '1,2,3', '99999999999']) expect(readRate(text)).toBeNull();
  });

  it('knows the decimals of every currency a group can have', () => {
    for (const currency of GROUP_CURRENCIES) expect(decimalsOf(currency)).toBe(2);
    expect(decimalsOf('JPY')).toBe(0);
    expect(decimalsOf('KWD')).toBe(3);
  });

  it('offers the same group currencies as the server', () => {
    const source = readFileSync('../backend/app/services/money.py', 'utf8');
    const listed = /GROUP_CURRENCIES = \(([^)]*)\)/.exec(source)![1].match(/[A-Z]{3}/g);
    expect(GROUP_CURRENCIES).toEqual(listed);
  });
});
