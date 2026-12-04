// SPDX-License-Identifier: FSL-1.1-MIT
import {
  monthEndSafeIdentityBuilder,
  readMonthEndSafeBuilder,
  unavailableMonthEndSafeBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import { MonthEndSafeStatus } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  isReadSafe,
  summarizeSafes,
} from '#/modules/month-end-balances/domain/helpers/month-end-safe.helpers';

describe('month-end Safe helpers', () => {
  const pending = {
    ...monthEndSafeIdentityBuilder().build(),
    status: MonthEndSafeStatus.Pending,
  };

  it('tells a read Safe from a pending or unavailable one', () => {
    expect(isReadSafe(readMonthEndSafeBuilder().build())).toBe(true);
    expect(isReadSafe(unavailableMonthEndSafeBuilder().build())).toBe(false);
    expect(isReadSafe(pending)).toBe(false);
  });

  it('is complete when every Safe is read, its total exact', () => {
    const safes = [
      readMonthEndSafeBuilder().with('total', '0.1').build(),
      readMonthEndSafeBuilder().with('total', '0.2').build(),
    ];

    expect(summarizeSafes(safes)).toEqual({ isComplete: true, total: '0.3' });
  });

  it('is incomplete with a Safe unread, its total the read Safes', () => {
    const safes = [
      readMonthEndSafeBuilder().with('total', '7').build(),
      unavailableMonthEndSafeBuilder().build(),
      pending,
    ];

    expect(summarizeSafes(safes)).toEqual({ isComplete: false, total: '7' });
  });

  it('is complete at 0 without Safes', () => {
    expect(summarizeSafes([])).toEqual({ isComplete: true, total: '0' });
  });
});
