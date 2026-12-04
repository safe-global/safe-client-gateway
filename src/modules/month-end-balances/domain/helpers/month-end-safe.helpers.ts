// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type MonthEndSafe,
  MonthEndSafeStatus,
  type ReadMonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { sumDecimalStrings } from '#/modules/portfolio/domain/portfolio-totals';

export function isReadSafe(safe: MonthEndSafe): safe is ReadMonthEndSafe {
  return safe.status === MonthEndSafeStatus.Read;
}

/**
 * Whether every Safe is read, and the sum of the read ones: the rule of a
 * closed month end and of the live period alike.
 */
export function summarizeSafes(safes: Array<MonthEndSafe>): {
  isComplete: boolean;
  total: string;
} {
  return {
    isComplete: safes.every(isReadSafe),
    total: sumDecimalStrings(
      safes.map((safe) => (isReadSafe(safe) ? safe.total : undefined)),
    ),
  };
}
