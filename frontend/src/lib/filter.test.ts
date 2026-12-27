import { describe, expect, it } from 'vitest';
import { filterOf } from './filter';

describe('filterOf', () => {
  it('is empty without a filter, whatever else stands in the address', () => {
    expect(filterOf(new URLSearchParams('open=filter&q=%20'))).toBe('');
  });

  it('says the same filter in the same way', () => {
    const one = filterOf(new URLSearchParams('person=3&q=Pizza&open=filter'));
    const other = filterOf(new URLSearchParams('q=Pizza&person=3'));
    expect(one).toBe('q=Pizza&person=3');
    expect(other).toBe(one);
  });
});
