// SPDX-License-Identifier: FSL-1.1-MIT
import {
  fetchedMonthEndSafeBuilder,
  monthEndSafeIdentityBuilder,
  unavailableMonthEndSafeBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import { MonthEndSafeStatus } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  isFetchedSafe,
  summarizeSafes,
} from '#/modules/month-end-balances/domain/helpers/month-end-safe.helpers';

describe('month-end Safe helpers', () => {
  const pending = {
    ...monthEndSafeIdentityBuilder().build(),
    status: MonthEndSafeStatus.Pending,
  };

  it('tells a fetched Safe from a pending or unavailable one', () => {
    expect(isFetchedSafe(fetchedMonthEndSafeBuilder().build())).toBe(true);
    expect(isFetchedSafe(unavailableMonthEndSafeBuilder().build())).toBe(false);
    expect(isFetchedSafe(pending)).toBe(false);
  });

  it('is complete when every Safe is fetched, its total exact', () => {
    const safes = [
      fetchedMonthEndSafeBuilder().with('total', '0.1').build(),
      fetchedMonthEndSafeBuilder().with('total', '0.2').build(),
    ];

    expect(summarizeSafes(safes)).toEqual({ isComplete: true, total: '0.3' });
  });

  it('is incomplete with a Safe not fetched, its total the fetched Safes', () => {
    const safes = [
      fetchedMonthEndSafeBuilder().with('total', '7').build(),
      unavailableMonthEndSafeBuilder().build(),
      pending,
    ];

    expect(summarizeSafes(safes)).toEqual({ isComplete: false, total: '7' });
  });

  it('is complete at 0 without Safes', () => {
    expect(summarizeSafes([])).toEqual({ isComplete: true, total: '0' });
  });
});
