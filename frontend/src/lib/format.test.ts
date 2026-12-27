import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFormat, initials } from './format';

describe('createFormat', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('formats calendar days per language, without the device time zone', () => {
    expect(createFormat('de').date('2026-12-01')).toBe('01.12.2026');
    expect(createFormat('en').date('2026-12-01T23:30:00')).toBe('01/12/2026');
    expect(createFormat('de').date(null)).toBe('–');
  });

  it('shows a moment from the server (UTC) in the device time zone', () => {
    vi.stubEnv('TZ', 'Europe/Vienna');
    expect(createFormat('de').moment('2026-12-01T07:00:00')).toBe('01.12.2026, 08:00');
    expect(createFormat('de').moment('2026-12-01T07:00:00Z')).toBe('01.12.2026, 08:00');
  });
});

describe('money', () => {
  const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

  it('shows as many decimals as the currency has, and never a sign', () => {
    const format = createFormat('de');
    expect(plain(format.money(123_450, 'EUR'))).toBe('1.234,50 €');
    expect(plain(format.money(-500, 'EUR'))).toBe('5,00 €');
    expect(plain(format.money(1234, 'JPY'))).toBe('1.234 ¥');
    expect(plain(format.money(1234, 'KWD'))).toBe('1,234 KWD');
    // Browsers leave out the decimals of some currencies; the server does not
    expect(plain(format.money(1234, 'HUF'))).toBe('12,34 HUF');
  });

  it('names months and currencies', () => {
    expect([createFormat('de').month('2026-12'), createFormat('en').month('2026-12-24')]).toEqual(['Dezember 2026', 'December 2026']);
    expect(createFormat('de').currency('CHF')).toBe('Schweizer Franken');
    expect(createFormat('de').number(1.0843)).toBe('1,0843');
  });
});

it('makes two letters of a name', () => {
  expect([initials('Lena'), initials('Anna Berg'), initials(' émile '), initials('')]).toEqual(['LE', 'AB', 'ÉM', '?']);
});
