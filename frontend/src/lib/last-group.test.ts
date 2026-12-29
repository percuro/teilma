import { beforeEach, describe, expect, it, vi } from 'vitest';
import { carriedTo, carryTo, dropCarried, forgetGroup, lastGroup, rememberGroup } from './last-group';

const alone = { id: 1, members: 1 };
const three = { id: 3, members: 4 };
const seven = { id: 7, members: 4 };
const groups = [alone, three, seven];

describe('the group something was entered in last', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    });
  });

  it('is the one with the most people until something is entered, the first of several', () => {
    expect(lastGroup(groups)).toEqual(three);
    rememberGroup(7);
    expect(lastGroup(groups)).toEqual(seven);
    forgetGroup();
    expect(lastGroup(groups)).toEqual(three);
    expect(lastGroup([])).toBeUndefined();
  });

  it('is none the person has left', () => {
    rememberGroup(9);
    expect(lastGroup(groups)).toEqual(three);
  });

  it('does without a store', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error(); }, setItem: () => { throw new Error(); }, removeItem: () => { throw new Error(); } });
    rememberGroup(7);
    forgetGroup();
    expect(lastGroup(groups)).toEqual(three);
  });

  it('hands over what was typed to one group only, until it is dropped', () => {
    const what = { title: 'Pizza', note: '', category: 'eating_out', date: '2026-12-29', amount: '10', photos: [] };
    carryTo(7, what);
    expect(carriedTo(3)).toBeNull();
    expect(carriedTo(7)).toBe(what);
    dropCarried();
    expect(carriedTo(7)).toBeNull();
  });
});
