import { expect, it } from 'vitest';
import type { Entry } from './types';
import { sinceEven } from './why';

const entry = (id: number, paid: Record<number, number>, owed: Record<number, number>) => {
  const rows = (of: Record<number, number>) => Object.entries(of).map(([user, cents]) => ({ user_id: Number(user), amount_cents: cents, total_cents: cents, value: null }));
  return { id, payers: rows(paid), shares: rows(owed) } as unknown as Entry;
};

it('goes back to the day somebody was even', () => {
  const dinner = entry(4, { 1: 3000 }, { 1: 1000, 2: 2000 });
  const others = entry(3, { 2: 500 }, { 3: 500 });
  const taxi = entry(2, { 2: 1000 }, { 1: 500, 2: 500 });
  const payment = entry(1, { 1: 700 }, { 2: 700 });
  const all = [dinner, others, taxi, payment];
  expect(sinceEven(all, 1, 1500)).toEqual({ entries: [dinner, taxi], even: payment });
  // Not loaded far enough, or never even
  expect(sinceEven(all.slice(0, 2), 1, 1500)).toEqual({ entries: [dinner], even: null });
  expect(sinceEven(all, 1, 2200)).toEqual({ entries: [dinner, taxi, payment], even: null });
  expect(sinceEven(all, 1, 0)).toEqual({ entries: [], even: dinner });
});
