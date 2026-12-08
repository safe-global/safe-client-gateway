// SPDX-License-Identifier: FSL-1.1-MIT
import type {
  MonthEndHolding,
  MonthEndSafe,
  MonthEndSafeSource,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { MonthEndSafeStatus } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';

/** The status of a Safe in a report: its month-end status, or `removed`. */
export const ReportSafeStatus = {
  ...MonthEndSafeStatus,
  /** In the period before, not in this one. */
  Removed: 'removed',
} as const;

export type ReportSafeStatus =
  (typeof ReportSafeStatus)[keyof typeof ReportSafeStatus];

/** One Safe of a period, without its holdings. */
export type ReportSafe = Pick<MonthEndSafe, 'chainId' | 'address' | 'name'> & {
  status: ReportSafeStatus;
  source: MonthEndSafeSource | null;
  fetchedAt: string | null;
  total: string | null;
};

export type SafeBreakdown = ReportSafe & { change: string | null };

export type NetworkBreakdown = {
  chainId: string;
  total: string;
  change: string | null;
};

export type AssetBreakdown = {
  assetId: string;
  symbol: string;
  name: string;
  type: string;
  protocol: string | null;
  chainIds: Array<string>;
  quantity: string;
  /** Null when no holding of the asset has a value. */
  value: string | null;
  quantityChange: string | null;
  valueChange: string | null;
};

export type ReportBreakdown = {
  comparable: boolean;
  bySafe: Array<SafeBreakdown>;
  byNetwork: Array<NetworkBreakdown>;
  byAsset: Array<AssetBreakdown>;
};

/** The totals of a period, without its Safes. */
export type ReportTotals = Omit<ReportSnapshot, 'safes'>;

/** One period of the list: its totals and its change. */
export type ReportSummary = ReportTotals & {
  /** The period the change is against, or null when there is none. */
  previousPeriod: string | null;
  change: string | null;
};

/** The opened period: its totals by Safe, by network and by asset. */
export type Report = ReportSummary & ReportBreakdown;

export type StatementSafe = ReportSafe & {
  /** Empty when the Safe was not fetched. */
  holdings: Array<MonthEndHolding>;
};

/** Every holding of a period, grouped by Safe; no changes. */
export type ReportStatement = ReportTotals & {
  safes: Array<StatementSafe>;
};
