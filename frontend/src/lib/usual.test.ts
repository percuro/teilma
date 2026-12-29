import { describe, expect, it } from 'vitest';
import type { Format } from './format';
import { readUsual, sayUsual, typedUsual } from './usual';

describe('how a group usually divides', () => {
  it('is equally, by percent or by shares', () => {
    expect(readUsual('equal', { 1: 'x' }, [1, 2])).toEqual({ split: null, left: 0 });
    expect(readUsual('percent', { 1: '62,5', 2: '37,5' }, [1, 2])).toEqual({
      split: { method: 'percent', shares: [{ user_id: 1, value: 6250 }, { user_id: 2, value: 3750 }] },
      left: 0,
    });
    // Nothing typed: usually no part
    expect(readUsual('shares', { 1: '2', 2: '' }, [1, 2]).split?.shares).toEqual([{ user_id: 1, value: 200 }, { user_id: 2, value: 0 }]);
  });

  it('waits until it can be used', () => {
    expect(readUsual('percent', { 1: '60' }, [1, 2])).toEqual({ split: undefined, left: 4000 });
    expect(readUsual('percent', { 1: '60', 2: '50' }, [1, 2])).toEqual({ split: undefined, left: -1000 });
    expect(readUsual('shares', { 1: 'two', 2: '1' }, [1, 2]).split).toBeUndefined();
    expect(readUsual('shares', { 1: '0' }, [1, 2]).split).toBeUndefined();
    expect(readUsual('shares', { 1: '10001' }, [1]).split).toBeUndefined();
  });

  it('starts with what is set', () => {
    const usual = { method: 'percent' as const, shares: [{ user_id: 1, value: 6250 }, { user_id: 9, value: 3750 }] };
    // Somebody left, somebody came: theirs is to be typed
    expect(typedUsual(usual, [1, 2], 'de')).toEqual({ percent: { 1: '62,5', 2: '' }, shares: { 1: '1', 2: '1' } });
    expect(typedUsual(null, [1], 'en')).toEqual({ percent: {}, shares: { 1: '1' } });
  });

  it('is said in a line', () => {
    const f = { number: (value: number) => String(value) } as Format;
    const shares = [{ user_id: 1, value: 200 }, { user_id: 2, value: 100 }, { user_id: 3, value: 0 }];
    const name = (id: number) => ['', 'Alex', 'Sam', 'Kim'][id];
    expect(sayUsual({ method: 'shares', shares }, name, f)).toBe('Alex 2, Sam 1');
    expect(sayUsual({ method: 'percent', shares }, name, f)).toBe('Alex 2\u00a0%, Sam 1\u00a0%');
  });
});
