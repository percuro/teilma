/** How a group usually divides, while it is being set. */
import type { Typed } from './expense';
import type { Format } from './format';
import { readHundredths, writeHundredths } from './money';
import { PERCENT_TOTAL } from './split';
import type { DefaultSplit } from './types';

export type UsualWay = 'equal' | DefaultSplit['method'];

/** In hundredths, as the server takes it */
const MOST_SHARES = 1_000_000;

export interface UsualReading {
  /** What to save, null for equally; undefined: something is missing or cannot be read */
  split: DefaultSplit | null | undefined;
  /** Percent still to be given to somebody, in hundredths; below 0: too much */
  left: number;
}

export function readUsual(way: UsualWay, typed: Typed, people: readonly number[]): UsualReading {
  if (way === 'equal') return { split: null, left: 0 };
  const shares = people.map((id) => ({ user_id: id, value: typed[id]?.trim() ? readHundredths(typed[id]) : 0 }));
  const sum = shares.reduce((all, share) => all + (share.value ?? 0), 0);
  const left = way === 'percent' ? PERCENT_TOTAL - sum : 0;
  const known = shares.every((share): share is { user_id: number; value: number } => share.value !== null && share.value <= MOST_SHARES);
  return { split: known && sum > 0 && left === 0 ? { method: way, shares } : undefined, left };
}

/** What the fields start with: what is set, or one share for each. */
export function typedUsual(usual: DefaultSplit | null, people: readonly number[], lang: 'de' | 'en'): Record<DefaultSplit['method'], Typed> {
  const set = new Map(usual?.shares.map((share) => [share.user_id, share.value]));
  const typed = Object.fromEntries(people.map((id) => [id, set.has(id) ? writeHundredths(set.get(id)!, lang) : '']));
  return {
    percent: usual?.method === 'percent' ? typed : {},
    shares: usual?.method === 'shares' ? typed : Object.fromEntries(people.map((id) => [id, '1'])),
  };
}

/** "Alex 60 %, Sam 40 %"; whoever usually has no part is left out. */
export function sayUsual({ method, shares }: DefaultSplit, name: (id: number) => string, f: Format): string {
  return shares
    .filter((share) => share.value > 0)
    .map((share) => `${name(share.user_id)} ${f.number(share.value / 100)}${method === 'percent' ? '\u00a0%' : ''}`)
    .join(', ');
}
