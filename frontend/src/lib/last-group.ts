/**
 * The group something was entered in last on this device: the next expense starts there. And what stands
 * in the form while somebody switches to another group.
 */
import type { PendingPhoto } from '../hooks/useDrafts';
import type { ExpenseFields } from './expense';

const KEY = 'app:last-group';

export function rememberGroup(id: number): void {
  try {
    localStorage.setItem(KEY, String(id));
  } catch {
    // private mode: the first group then
  }
}

export function forgetGroup(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing was kept
  }
}

/** The last one if the person is still in it, otherwise their first. */
export function lastGroup<G extends { id: number }>(groups: readonly G[]): G | undefined {
  let last: string | null = null;
  try {
    last = localStorage.getItem(KEY);
  } catch {
    // as if there was none
  }
  return groups.find((group) => String(group.id) === last) ?? groups[0];
}

/** What is the same in every group; who paid and how it is divided starts anew. */
export type Carried = Pick<ExpenseFields, 'title' | 'note' | 'category' | 'date' | 'amount'> & { photos: PendingPhoto[] };

let carried: { to: number; what: Carried } | null = null;

export function carryTo(group: number, what: Carried): void {
  carried = { to: group, what };
}

export const carriedTo = (group: number): Carried | null => (carried?.to === group ? carried.what : null);

export function dropCarried(): void {
  carried = null;
}
