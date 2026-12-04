// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type MonthEndBalance,
  MonthEndBalanceState,
  type MonthEndBalanceSummary,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { isReadSafe } from '#/modules/month-end-balances/domain/helpers/month-end-safe.helpers';
import {
  getPreviousPeriodEnd,
  toPeriod,
} from '#/modules/month-end-balances/domain/helpers/period-end.helpers';
import type {
  ReportStatement,
  ReportSummary,
  ReportTotals,
} from '#/modules/reports/domain/entities/report.entity';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';
import { getTotalChange } from '#/modules/reports/domain/report-breakdown';
import { toReportSafe } from '#/modules/reports/domain/report-safes';

/** The month ends that GET /reports lists. */
export const LISTED_PERIODS = 6;

/** Only the totals, so a snapshot passed in never brings its Safes along. */
function pickTotals(totals: ReportTotals): ReportTotals {
  return {
    period: totals.period,
    periodEnd: totals.periodEnd,
    state: totals.state,
    fiatCode: totals.fiatCode,
    total: totals.total,
    safeCount: totals.safeCount,
    capturedAt: totals.capturedAt,
    closedAt: totals.closedAt,
  };
}

/**
 * The totals of a stored month end.
 *
 * @param row - A row with or without its payload; the payload is left out
 * @returns The totals that every report route shows for the period
 */
export function toSnapshotTotals(row: MonthEndBalanceSummary): ReportTotals {
  return pickTotals({ ...row, period: toPeriod(row.periodEnd) });
}

export function toSnapshot(row: MonthEndBalance): ReportSnapshot {
  return { ...toSnapshotTotals(row), safes: row.payload.safes };
}

/** The totals of a period and its change against `previous`. */
export function toSummary(
  current: ReportTotals,
  previous: ReportTotals | null,
): ReportSummary {
  const change = getTotalChange(current, previous);
  return {
    ...pickTotals(current),
    previousPeriod: change === null ? null : (previous?.period ?? null),
    change,
  };
}

/**
 * The newest month ends, each with its change against the month before it.
 *
 * @param rows - The newest rows first, one more than listed, so the oldest
 *   listed month has the month before it
 */
export function summarizePeriods(
  rows: Array<MonthEndBalanceSummary>,
): Array<ReportSummary> {
  const byPeriodEnd = new Map(rows.map((row) => [row.periodEnd, row]));
  return rows.slice(0, LISTED_PERIODS).map((row) => {
    const previous = byPeriodEnd.get(getPreviousPeriodEnd(row.periodEnd));
    return toSummary(
      toSnapshotTotals(row),
      previous ? toSnapshotTotals(previous) : null,
    );
  });
}

/** The month end that `now` is compared with: the newest complete one. */
export function findNewestComplete<
  T extends Pick<MonthEndBalanceSummary, 'state'>,
>(rows: Array<T>): T | null {
  return (
    rows.find((row) => row.state === MonthEndBalanceState.Complete) ?? null
  );
}

/**
 * Every holding of a period, grouped by Safe.
 *
 * @param snapshot - A stored month end or the live period
 * @returns The totals and each Safe with its holdings; a Safe that was not
 *   read has none
 */
export function toStatement(snapshot: ReportSnapshot): ReportStatement {
  return {
    ...pickTotals(snapshot),
    safes: snapshot.safes.map((safe) => ({
      ...toReportSafe(safe),
      holdings: isReadSafe(safe) ? safe.holdings : [],
    })),
  };
}
