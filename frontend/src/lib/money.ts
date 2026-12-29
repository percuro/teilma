import { MAX_AMOUNT } from './split';

/** One number of an amount: see readAmount. */
function readNumber(text: string, decimals: number): number | null {
  const plain = text.replace(/[\s\u00a0\u202f'’]/g, '').replace(/^(?:[A-Z]{3}|\p{Sc})|(?:[A-Z]{3}|\p{Sc})$/gu, '');
  const read = (whole: string, separator: string) => new RegExp(`^(${whole})${decimals > 0 ? `(?:${separator}(\\d{1,${decimals}}))?` : '()'}$`).exec(plain);
  // Points and commas are only read as thousands if there is no other way to read them
  const found = read('\\d+', '[.,]') ?? read('\\d{1,3}(?:\\.\\d{3})+', ',') ?? read('\\d{1,3}(?:,\\d{3})+', '\\.');
  if (!found) return null;
  return Number(found[1].replace(/[.,]/g, '')) * 10 ** decimals + Number((found[2] ?? '').padEnd(decimals, '0') || 0);
}

/** "3×2,50", or the other way round: one of the two says how often and has no decimals. */
function readProduct(text: string, decimals: number): number | null {
  const parts = text.split(/[×*]/);
  if (parts.length === 1) return readNumber(text, decimals);
  const often = parts.findIndex((part) => /^\s*\d{1,4}\s*$/.test(part));
  if (parts.length > 2 || often < 0) return null;
  const each = readNumber(parts[1 - often], decimals);
  return each === null ? null : Number(parts[often]) * each;
}

/**
 * Amounts as people type them: "1.234,56", "1,234.56", "39,9" or "20 €" in the smallest unit of a
 * currency with `decimals` decimals; null for anything else. The last separator is the decimal one if
 * no more digits follow it than the currency has, whatever the language: phones offer only one of them.
 * A receipt can be added up on the way: "12,50+3,90", "20-2,50", "3×2,50".
 */
export function readAmount(text: string, decimals = 2): number | null {
  // The signs stand at the odd places; "-5" begins with nothing and is no amount
  const terms = text.split(/([+−-])/);
  let sum = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const value = readProduct(terms[i], decimals);
    if (value === null) return null;
    sum += i === 0 || terms[i - 1] === '+' ? value : -value;
  }
  return sum >= 0 && sum <= MAX_AMOUNT ? sum : null;
}

/** Whether there is something to work out, so that the result is worth saying. */
export const isCalculation = (text: string): boolean => /[+−×*-]/.test(text);

/** Whether a field says nothing wrong (yet): empty, an amount, or one with a sign at the end after which something still comes. */
export const isAmountSoFar = (text: string, decimals = 2): boolean =>
  text.trim() === '' || readAmount(text.replace(/[+−×*-]\s*$/, ''), decimals) !== null;

/** An amount to edit: "1234,56", without thousands and without the sign of the currency. */
export function writeAmount(value: number, lang: 'de' | 'en', decimals = 2): string {
  const digits = String(value).padStart(decimals + 1, '0');
  if (decimals === 0) return digits;
  const [whole, rest] = [digits.slice(0, -decimals), digits.slice(-decimals)];
  return /^0+$/.test(rest) ? whole : `${whole}${lang === 'de' ? ',' : '.'}${rest}`;
}

/** Percentages and shares as people type them, in hundredths: "33,5" → 3350. */
export function readHundredths(text: string): number | null {
  const found = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text.replace(/[\s\u00a0\u202f%]/g, ''));
  return found ? Number(found[1]) * 100 + Number((found[2] ?? '').padEnd(2, '0')) : null;
}

export function writeHundredths(value: number, lang: 'de' | 'en'): string {
  return String(value / 100).replace('.', lang === 'de' ? ',' : '.');
}
