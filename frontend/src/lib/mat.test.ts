import { expect, it } from 'vitest';
import { sliceMat } from './mat';

it('cuts one piece for each person, the own one first and pulled out', () => {
  const slices = sliceMat(new Map([[1, 250], [2, 500], [3, 250], [4, 0]]), 2);
  expect(slices.map((s) => [s.id, s.mine])).toEqual([[2, true], [1, false], [3, false]]);
  // Half of it, from the top to the bottom on the right side
  expect(slices[0].path).toBe('M0 0L0 -46A46 46 0 0 1 0 46Z');
  expect([slices[0].dx, slices[0].dy]).toEqual([3.5, 0]);
  expect(slices[2].path).toBe('M0 0L-46 0A46 46 0 0 1 0 -46Z');
  expect([slices[1].dx, slices[1].dy]).toEqual([0, 0]);
});

it('takes the long way round for more than half', () => {
  expect(sliceMat([[1, 3], [2, 1]], 9)[0].path).toBe('M0 0L0 -46A46 46 0 1 1 -46 0Z');
});

it('is whole for one person and nothing for none', () => {
  expect(sliceMat([[1, 5]], 1)).toMatchObject([{ id: 1, mine: true, dx: 0, at: { x: 0, y: 0 } }]);
  expect(sliceMat([[1, 0]], 1)).toEqual([]);
});

it('leaves out letters where there is no room', () => {
  expect(sliceMat([[1, 95], [2, 5]], 1).map((s) => s.at !== null)).toEqual([true, false]);
});
