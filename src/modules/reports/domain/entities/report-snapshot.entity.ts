// SPDX-License-Identifier: FSL-1.1-MIT
import type {
  MonthEndBalanceState,
  MonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';

/** A stored month end, or the live balances of `now`, in one shape. */
export type ReportSnapshot = {
  /** YYYY-MM, or `now`. */
  period: string;
  /** Null for `now`. */
  periodEnd: string | null;
  state: MonthEndBalanceState;
  fiatCode: string;
  /** The sum of the fetched Safes; null while in progress. */
  total: string | null;
  safeCount: number;
  capturedAt: Date;
  closedAt: Date | null;
  safes: Array<MonthEndSafe>;
};
