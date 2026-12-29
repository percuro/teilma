/** Why a balance is what it is: what happened since it was even the last time. */
import { effectOn } from './expense';
import type { Entry } from './types';

export interface Since {
  /** Newest first: what changed the balance since then */
  entries: Entry[];
  /** The entry that made it even, or null: it never was, or that is not loaded yet */
  even: Entry | null;
}

/** `entries` newest first. Going back, what each changed is taken off the balance until nothing is left of it. */
export function sinceEven(entries: readonly Entry[], person: number, balance: number): Since {
  const since: Entry[] = [];
  let left = balance;
  for (const entry of entries) {
    if (left === 0) return { entries: since, even: entry };
    const effect = effectOn(entry, person);
    if (effect === 0) continue;
    since.push(entry);
    left -= effect;
  }
  return { entries: since, even: null };
}
