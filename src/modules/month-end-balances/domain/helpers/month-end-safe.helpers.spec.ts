// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  fetchedMonthEndSafeBuilder,
  monthEndSafeIdentityBuilder,
  unavailableMonthEndSafeBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import { MonthEndSafeStatus } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  findSafeName,
  isFetchedSafe,
  summarizeSafes,
} from '#/modules/month-end-balances/domain/helpers/month-end-safe.helpers';
import { addressBookItemBuilder } from '#/modules/spaces/domain/address-books/entities/__tests__/address-book-item.db.builder';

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

  it('names a Safe after its address book entry on the same chain', () => {
    const safe = monthEndSafeIdentityBuilder().build();
    const item = addressBookItemBuilder()
      .with('address', safe.address)
      .with('chainIds', [safe.chainId])
      .build();
    const otherChainItem = addressBookItemBuilder()
      .with('address', safe.address)
      .with('chainIds', [`${safe.chainId}0`])
      .build();

    expect(findSafeName([otherChainItem, item], safe)).toBe(item.name);
    expect(findSafeName([otherChainItem], safe)).toBeNull();
  });
});
