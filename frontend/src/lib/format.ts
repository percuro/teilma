/** Formatting for display; depends on the interface language. */
import { decimalsOf } from './split';

export type Language = 'de' | 'en';

/** Intl locale for a language: the browser's regional variant if it matches (de-AT, en-US …). */
export function intlLocale(lang: Language): string {
  const browser = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
  return browser.find((l) => l?.toLowerCase().startsWith(lang)) ?? (lang === 'de' ? 'de-DE' : 'en-GB');
}

export interface Format {
  lang: Language;
  /** A calendar day ("2026-12-01" or the start of a timestamp): "01.12.2026" */
  date(iso: string | null | undefined): string;
  /** A moment stored by the server in UTC ("2026-12-01T07:00:00"), in the device's time zone: "01.12.2026, 08:00" */
  moment(utc: string): string;
  /** The weekday of a day, short: "Di", "Tue" */
  weekday(iso: string): string;
  /** A day near today: "Di 8.12.", "Tue 8 Dec" */
  short(iso: string): string;
  /** A day in words, for screen readers: "Dienstag, 8. Dezember", "Tuesday 8 December" */
  long(iso: string): string;
  /** "2026-12" or a day of it: "Dezember 2026", "December 2026" */
  month(iso: string): string;
  /** An amount without a direction: "€ 1.234,50", "¥1,235". Which way it goes is said in words beside it. */
  money(cents: number, currency: string): string;
  /** A plain number with as many decimals as it has: "1,0843" */
  number(value: number): string;
  /** The name of a currency: "Schweizer Franken" */
  currency(code: string): string;
}

const utcDay = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

const DASH = '–';

export function createFormat(lang: Language): Format {
  const locale = intlLocale(lang);
  const dates = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const moments = new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const weekdays = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const longDays = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const shortMonths = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const months = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const numbers = new Intl.NumberFormat(locale, { maximumSignificantDigits: 10 });
  const currencyNames = new Intl.DisplayNames(locale, { type: 'currency' });
  const amounts = new Map<string, Intl.NumberFormat>();
  const amountFormat = (currency: string) => {
    let format = amounts.get(currency);
    if (!format) {
      // The decimals of our own list: the server counts with it, and browsers differ for some currencies
      const digits = decimalsOf(currency);
      format = new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
      amounts.set(currency, format);
    }
    return format;
  };
  // "Di." → "Di": the band of the leaf is narrow
  const weekday = (iso: string) => weekdays.format(utcDay(iso)).replace(/\.$/, '');
  return {
    lang,
    date: (iso) => (iso ? dates.format(utcDay(iso)) : DASH),
    weekday,
    short: (iso) => {
      const day = utcDay(iso);
      if (lang === 'de') return `${weekday(iso)} ${day.getUTCDate()}.${day.getUTCMonth() + 1}.`;
      return `${weekday(iso)} ${shortMonths.format(day)}`;
    },
    long: (iso) => longDays.format(utcDay(iso)),
    month: (iso) => months.format(utcDay(`${iso.slice(0, 7)}-01`)),
    money: (cents, currency) => amountFormat(currency).format(Math.abs(cents) / 10 ** decimalsOf(currency)),
    number: (value) => numbers.format(value),
    currency: (code) => currencyNames.of(code) ?? code,
    moment: (utc) => moments.format(new Date(/[zZ]|[+-]\d\d:\d\d$/.test(utc) ? utc : `${utc}Z`)),
  };
}

/** Two letters for the circle next to a name: "Lena" → "LE", "Anna Berg" → "AB". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length > 1 ? [...words[0]][0] + [...words[1]][0] : [...words[0]].slice(0, 2).join('');
  return letters.toLocaleUpperCase();
}
