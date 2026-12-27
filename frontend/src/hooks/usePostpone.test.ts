import { describe, expect, it } from 'vitest';
import { nextSaturday, postponeDays } from './usePostpone';

describe('the days offered for postponing', () => {
  it('offers tomorrow, in three days and the Saturday', () => {
    // Tuesday, 1 December 2026
    expect(postponeDays('2026-12-01').map((choice) => choice.day)).toEqual(['2026-12-02', '2026-12-04', '2026-12-05']);
  });

  it('offers the Saturday once when it is tomorrow or in three days', () => {
    // Friday: tomorrow is the Saturday
    expect(postponeDays('2026-12-04').map((choice) => choice.key)).toEqual(['tomorrow', 'inThreeDays']);
    // Wednesday: in three days is the Saturday
    expect(postponeDays('2026-12-02').map((choice) => choice.key)).toEqual(['tomorrow', 'inThreeDays']);
  });

  it('takes the Saturday a week on when today is one', () => {
    expect(nextSaturday('2026-12-05')).toBe('2026-12-12');
  });
});
