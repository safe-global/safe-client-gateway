// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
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
    // Without decimals: the sum drops trailing zeros, as in 12.30 -> 12.3.
    const total = faker.finance.amount({ dec: 0 });
    const safes = [
      fetchedMonthEndSafeBuilder().with('total', total).build(),
      unavailableMonthEndSafeBuilder().build(),
      pending,
    ];

    expect(summarizeSafes(safes)).toEqual({ isComplete: false, total });
  });

  it('is complete at 0 without Safes', () => {
    expect(summarizeSafes([])).toEqual({ isComplete: true, total: '0' });
  });
});
