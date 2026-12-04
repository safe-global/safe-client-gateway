// SPDX-License-Identifier: FSL-1.1-MIT
import { getChainAddressKey } from '#/domain/common/utils/chain-address-key';
import {
  type MonthEndBalance,
  MonthEndBalanceState,
  type MonthEndBalanceUpdate,
  MonthEndReadError,
  type MonthEndSafe,
  MonthEndSafeStatus,
  type OpenMonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  isReadSafe,
  summarizeSafes,
} from '#/modules/month-end-balances/domain/helpers/month-end-safe.helpers';
import type { MonthEndSafeResult } from '#/modules/month-end-reading/domain/entities/month-end-read.entity';

/** The Safes of a row that a run still has to read. */
export function getOpenSafes(row: MonthEndBalance): Array<OpenMonthEndSafe> {
  return row.payload.safes.filter(
    (safe): safe is OpenMonthEndSafe => !isReadSafe(safe),
  );
}

/**
 * Merges the results of a run into an open row. A Safe that is already read
 * keeps its value, so a slower writer never replaces it. The row is complete
 * once every Safe is read; a closing run makes it incomplete otherwise.
 *
 * @param args.current - The row as stored, locked by the caller
 * @param args.results - The results of this run, for some of its Safes
 * @param args.closesRows - Whether to close the row: no later run reads it
 * @param args.now - The time of the write
 */
export function advanceMonthEnd(args: {
  current: MonthEndBalance;
  results: Array<MonthEndSafeResult>;
  closesRows: boolean;
  now: Date;
}): MonthEndBalanceUpdate {
  const results = new Map(
    args.results.map((result) => [getChainAddressKey(result), result]),
  );
  const merged = args.current.payload.safes.map(
    (safe): MonthEndSafe =>
      isReadSafe(safe) ? safe : (results.get(getChainAddressKey(safe)) ?? safe),
  );
  // Closing turns a pending Safe unavailable, which leaves the total as is.
  const { isComplete, total } = summarizeSafes(merged);
  if (!(isComplete || args.closesRows)) {
    return {
      state: MonthEndBalanceState.InProgress,
      total: null,
      closedAt: null,
      payload: { safes: merged },
    };
  }
  const safes = merged.map(
    (safe): MonthEndSafe =>
      safe.status === MonthEndSafeStatus.Pending
        ? {
            ...safe,
            status: MonthEndSafeStatus.Unavailable,
            error: MonthEndReadError.NotAttempted,
            attemptedAt: args.now.toISOString(),
          }
        : safe,
  );
  return {
    state: isComplete
      ? MonthEndBalanceState.Complete
      : MonthEndBalanceState.Incomplete,
    total,
    closedAt: args.now,
    payload: { safes },
  };
}
