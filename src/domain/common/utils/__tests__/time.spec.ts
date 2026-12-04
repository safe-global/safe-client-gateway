// SPDX-License-Identifier: FSL-1.1-MIT
import { getLastDayOfMonth } from '#/domain/common/utils/time';

describe('getLastDayOfMonth', () => {
  it('gives the last day of a month at 00:00 UTC', () => {
    expect(getLastDayOfMonth(2026, 10)).toStrictEqual(
      new Date('2026-11-30T00:00:00.000Z'),
    );
  });

  it('gives 29 February in a leap year', () => {
    expect(getLastDayOfMonth(2028, 1).getUTCDate()).toBe(29);
  });

  it('rolls a month past 11 into the next year', () => {
    expect(getLastDayOfMonth(2026, 12)).toStrictEqual(
      new Date('2027-01-31T00:00:00.000Z'),
    );
  });

  it('rolls a month below 0 into the year before', () => {
    expect(getLastDayOfMonth(2027, -1)).toStrictEqual(
      new Date('2026-12-31T00:00:00.000Z'),
    );
  });
});
