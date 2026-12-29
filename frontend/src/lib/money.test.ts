import { describe, expect, it } from 'vitest';
import { isAmountSoFar, isCalculation, readAmount, readHundredths, writeAmount, writeHundredths } from './money';

describe('amounts as people type them', () => {
  it.each([
    ['1.234,56', 2, 123456], ['1,234.56', 2, 123456], ['39,9', 2, 3990], ['20', 2, 2000], ['20 €', 2, 2000], ['€ 20.50', 2, 2050],
    ['CHF 1’250.50', 2, 125050], ['12 EUR', 2, 1200], ['1.234', 2, 123400], ['1.234.567', 2, 123456700], ['0,05', 2, 5], ['007', 2, 700],
    ['1500', 0, 1500], ['1.500', 0, 1500], ['1,500', 0, 1500], ['1,234', 3, 1234], ['0,5', 3, 500], ['1.234,567', 3, 1234567],
  ])('%s with %i decimals', (text, decimals, expected) => expect(readAmount(text, decimals)).toBe(expected));

  it.each([['', 2], ['-5', 2], ['1,2345', 2], ['12,5', 0], ['1.23.456', 2], ['1,234,56', 2], ['zehn', 2], ['99999999999999', 2]])(
    'refuses %s with %i decimals', (text, decimals) => expect(readAmount(text, decimals)).toBeNull());

  it.each([
    ['5 + 5', 1000], ['12,50+3,90', 1640], ['20-2,50', 1750], ['3×2,50', 750], ['2,50 * 3', 750], ['3x2', null], ['1.200+3×2,5-0,50', 120700],
    ['12,50+', null], ['+5', null], ['5++5', null], ['2-3', null], ['2,5×2,5', null], ['2×3×4', null], ['5-5', 0],
  ])('adds up %s', (text, expected) => expect(readAmount(text)).toBe(expected));

  it('says nothing wrong while somebody is still adding up', () => {
    for (const text of ['', ' ', '12', '12,50+', '12,50 × ', '3+4-']) expect(isAmountSoFar(text)).toBe(true);
    for (const text of ['+', '-5', 'zehn', '5++', '12,5555+']) expect(isAmountSoFar(text)).toBe(false);
    expect(isCalculation('12,50')).toBe(false);
    expect(isCalculation('12,50-1')).toBe(true);
  });

  it('writes what it reads', () => {
    for (const [value, decimals] of [[0, 2], [5, 2], [100, 2], [123456, 2], [1500, 0], [1, 3], [1234567, 3]] as const) {
      for (const lang of ['de', 'en'] as const) expect(readAmount(writeAmount(value, lang, decimals), decimals)).toBe(value);
    }
    expect(writeAmount(3990, 'de')).toBe('39,90');
    expect(writeAmount(2000, 'en')).toBe('20');
  });

  it('reads percentages and shares', () => {
    expect(readHundredths('33,33 %')).toBe(3333);
    expect(readHundredths('1.5')).toBe(150);
    expect(readHundredths('-1')).toBeNull();
    expect(readHundredths('1,234')).toBeNull();
    expect(writeHundredths(3350, 'de')).toBe('33,5');
  });
});
