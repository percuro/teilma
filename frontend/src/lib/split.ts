import currencies from '../../../currencies.json' with { type: 'json' };

/**
 * How an amount is divided, for the preview while an expense is being entered. The server decides;
 * both follow docs/calculation.md and are checked against backend/tests/fixtures/split_cases.json.
 *
 * Amounts are whole numbers in the smallest unit of their currency. What is multiplied goes through
 * BigInt: an amount times a weight can be larger than JavaScript counts exactly.
 */

export const DECIMALS: Readonly<Record<string, number>> = currencies;
export const decimalsOf = (currency: string): number => DECIMALS[currency] ?? 2;

/** Currencies a group can keep its balances in (backend: money.GROUP_CURRENCIES) */
export const GROUP_CURRENCIES = ['EUR', 'CHF', 'USD', 'GBP', 'CZK', 'HUF', 'PLN', 'SEK', 'NOK', 'DKK'];

export const MAX_AMOUNT = 10 ** 12;
export const MAX_TOTAL = 10 ** 11;
/** Percentages in hundredths */
export const PERCENT_TOTAL = 10_000;

/** The number of a day with 0001-01-01 as day 1 (1970-01-01 is day 719163). */
export function dayNumber(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000) + 719_163;
}

/** Everyone the exact part rounded down; the odd cents go to the largest cut-off parts, ties in turn from `offset`. */
export function apportion(total: number, weights: number[], offset = 0): number[] {
  if (weights.length === 0 || weights.some((weight) => weight <= 0)) throw new Error('weights must be positive');
  const count = weights.length;
  const whole = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  const products = weights.map((weight) => BigInt(total) * BigInt(weight));
  const parts = products.map((product) => Number(product / whole));
  const rests = products.map((product) => product % whole);
  const turn = (i: number) => (((i - offset) % count) + count) % count;
  const order = weights.map((_, i) => i).sort((a, b) => (rests[a] === rests[b] ? turn(a) - turn(b) : rests[a] > rests[b] ? -1 : 1));
  const missing = total - parts.reduce((sum, part) => sum + part, 0);
  for (const i of order.slice(0, missing)) parts[i] += 1;
  return parts;
}

/** Person → cents, for person → weight. */
export function divide(total: number, weights: ReadonlyMap<number, number>, day: string): Map<number, number> {
  const people = [...weights.keys()].sort((a, b) => a - b);
  if (people.length === 0) return new Map();
  const parts = apportion(total, people.map((id) => weights.get(id)!), (dayNumber(day) + total) % people.length);
  return new Map(people.map((id, i) => [id, parts[i]]));
}

/** A rate as people type it ("0,9412") as the server reads it ("0.9412"); null for anything else. */
export function readRate(text: string): string | null {
  const plain = text.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  if (!/^\d{1,10}(\.\d{1,20})?$/.test(plain)) return null;
  const value = Number(plain);
  return value >= 1e-9 && value <= 1e9 ? plain : null;
}

/** An amount in the group's currency, rounded half up: one unit of `currency` is worth `rate` units of it. */
export function convert(amount: number, currency: string, rate: string, groupCurrency: string): number {
  const [whole, fraction = ''] = rate.split('.');
  let above = BigInt(amount) * BigInt(whole + fraction);
  let below = 10n ** BigInt(fraction.length);
  const shift = decimalsOf(groupCurrency) - decimalsOf(currency);
  if (shift >= 0) above *= 10n ** BigInt(shift);
  else below *= 10n ** BigInt(-shift);
  return Number((2n * above + below) / (2n * below));
}
