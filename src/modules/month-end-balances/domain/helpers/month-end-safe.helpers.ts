// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type FetchedMonthEndSafe,
  type MonthEndSafe,
  type MonthEndSafeIdentity,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { sumDecimalStrings } from '#/modules/portfolio/domain/portfolio-totals';
import type { AddressBookDbItem } from '#/modules/spaces/domain/address-books/entities/address-book-item.db.entity';

export function isFetchedSafe(safe: MonthEndSafe): safe is FetchedMonthEndSafe {
  return safe.status === MonthEndSafeStatus.Fetched;
}

/**
 * Whether every Safe is fetched, and the sum of the fetched ones: the rule of a
 * closed month end and of the live period alike.
 */
export function summarizeSafes(safes: Array<MonthEndSafe>): {
  isComplete: boolean;
  total: string;
} {
  return {
    isComplete: safes.every(isFetchedSafe),
    total: sumDecimalStrings(
      safes.map((safe) => (isFetchedSafe(safe) ? safe.total : undefined)),
    ),
  };
}

/** The address book name of a Safe on its chain, or null without one. */
export function findSafeName(
  items: Array<AddressBookDbItem>,
  safe: Pick<MonthEndSafeIdentity, 'chainId' | 'address'>,
): string | null {
  const item = items.find(
    ({ address, chainIds }) =>
      address.toLowerCase() === safe.address.toLowerCase() &&
      chainIds.includes(safe.chainId),
  );
  return item?.name ?? null;
}
