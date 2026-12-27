/** A rule in plain words: "jeden Donnerstag", "alle 3 Monate am 30.", "4 Wochen nach Erledigung". */
import type { Messages } from '../i18n';
import { weekdayIndex } from './dates';
import type { Rule } from './recurrence';

/** The weekdays of a bit mask (bit 0 = Monday), Monday first. */
export function weekdaysOf(mask: number): number[] {
  return [0, 1, 2, 3, 4, 5, 6].filter((day) => mask & (1 << day));
}

export function describeRule(rule: Rule, anchor: string, t: Messages): string {
  const r = t.rule;
  const n = rule.interval;
  if (rule.freq === 'once') return r.once;
  if (rule.base === 'floating') return r.afterDone(n, r.unit(rule.freq, n));
  if (rule.freq === 'day') return r.daily(n);
  if (rule.freq === 'week') {
    const days = weekdaysOf(rule.weekdays || 1 << weekdayIndex(anchor));
    return r.weekly(n, days.map((day) => r.weekdays[day]), days.map((day) => r.weekdaysShort[day]));
  }
  const day = rule.month_day ?? Number(anchor.slice(8, 10));
  const nthWeekday = r.weekdays[rule.nth_weekday ?? 0];
  if (rule.freq === 'month') {
    return r.monthly(n, rule.nth !== null ? r.onNth(rule.nth, nthWeekday) : r.onDay(day));
  }
  const month = r.months[(rule.month ?? Number(anchor.slice(5, 7))) - 1];
  return r.yearly(n, rule.nth !== null ? r.onNthIn(rule.nth, nthWeekday, month) : r.onDayIn(day, month));
}
