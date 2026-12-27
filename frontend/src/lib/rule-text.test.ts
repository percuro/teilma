import { describe, expect, it } from 'vitest';
import { de } from '../i18n/de';
import { en } from '../i18n/en';
import { DEFAULT_RULE, type Rule } from './recurrence';
import { describeRule } from './rule-text';

// A Tuesday
const ANCHOR = '2026-12-01';
const rule = (change: Partial<Rule>): Rule => ({ ...DEFAULT_RULE, ...change });

describe('a rule in plain words', () => {
  it.each([
    [rule({}), 'einmalig', 'one-off'],
    [rule({ freq: 'day' }), 'täglich', 'daily'],
    [rule({ freq: 'day', interval: 3 }), 'alle 3 Tage', 'every 3 days'],
    [rule({ freq: 'week' }), 'jeden Dienstag', 'every Tuesday'],
    [rule({ freq: 'week', weekdays: 0b1001 }), 'Mo und Do', 'Mon and Thu'],
    [rule({ freq: 'week', interval: 2, weekdays: 0b10101 }), 'alle 2 Wochen Mo, Mi und Fr', 'every 2 weeks Mon, Wed and Fri'],
    [rule({ freq: 'month', month_day: 1 }), 'monatlich am 1.', 'monthly on the 1st'],
    [rule({ freq: 'month', interval: 3, month_day: -1 }), 'alle 3 Monate am Monatsletzten', 'every 3 months on the last day'],
    [rule({ freq: 'month', nth: 2, nth_weekday: 1 }), 'monatlich am 2. Dienstag', 'monthly on the 2nd Tuesday'],
    [rule({ freq: 'month', nth: -1, nth_weekday: 4 }), 'monatlich am letzten Freitag', 'monthly on the last Friday'],
    [rule({ freq: 'year', month_day: 29, month: 2 }), 'jährlich am 29. Februar', 'yearly on February 29'],
    [rule({ freq: 'year' }), 'jährlich am 1. Dezember', 'yearly on December 1'],
    [rule({ freq: 'week', interval: 4, base: 'floating' }), '4 Wochen nach Erledigung', '4 weeks after it was done'],
    [rule({ freq: 'month', base: 'floating' }), '1 Monat nach Erledigung', '1 month after it was done'],
  ])('%#', (given, german, english) => {
    expect(describeRule(given, ANCHOR, de)).toBe(german);
    expect(describeRule(given, ANCHOR, en)).toBe(english);
  });

  it('counts in English', () => {
    expect([11, 12, 13, 21, 22, 23].map((day) => describeRule(rule({ freq: 'month', month_day: day }), ANCHOR, en))).toEqual([
      'monthly on the 11th', 'monthly on the 12th', 'monthly on the 13th', 'monthly on the 21st', 'monthly on the 22nd', 'monthly on the 23rd',
    ]);
  });
});
