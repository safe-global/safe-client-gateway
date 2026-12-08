// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type FetchedMonthEndSafe,
  type MonthEndSafe,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { sumDecimalStrings } from '#/modules/portfolio/domain/portfolio-totals';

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
