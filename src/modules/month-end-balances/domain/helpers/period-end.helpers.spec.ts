// SPDX-License-Identifier: FSL-1.1-MIT
import {
  getPeriodEndBefore,
  getPreviousPeriodEnd,
  toPeriod,
  toPeriodEnd,
} from '#/modules/month-end-balances/domain/helpers/period-end.helpers';

describe('period end helpers', () => {
  it.each([
    ['2026-12-01T00:00:00.000Z', '2026-11-30'],
    ['2026-12-31T23:59:59.999Z', '2026-11-30'],
    ['2027-01-01T05:00:00.000Z', '2026-12-31'],
    ['2028-03-01T00:00:00.000Z', '2028-02-29'],
  ])('ends the period before %s on %s', (date, periodEnd) => {
    expect(getPeriodEndBefore(new Date(date))).toBe(periodEnd);
  });

  it.each([
    ['2026-11', '2026-11-30'],
    ['2026-12', '2026-12-31'],
    ['2028-02', '2028-02-29'],
    ['2027-02', '2027-02-28'],
  ])('ends %s on %s', (period, periodEnd) => {
    expect(toPeriodEnd(period)).toBe(periodEnd);
    expect(toPeriod(periodEnd)).toBe(period);
  });

  it.each(['2026-00', '2026-13'])(
    'throws for %s instead of rolling into another year',
    (period) => {
      expect(() => toPeriodEnd(period)).toThrow(RangeError);
    },
  );

  it.each([
    ['2026-11-30', '2026-10-31'],
    ['2027-01-31', '2026-12-31'],
    ['2028-03-31', '2028-02-29'],
  ])('puts the month before %s at %s', (periodEnd, previous) => {
    expect(getPreviousPeriodEnd(periodEnd)).toBe(previous);
  });
});
