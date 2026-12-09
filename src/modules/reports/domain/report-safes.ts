// SPDX-License-Identifier: FSL-1.1-MIT
import type { MonthEndSafe } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { isFetchedSafe } from '#/modules/month-end-balances/domain/helpers/month-end-safe.helpers';
import type { ReportSafe } from '#/modules/reports/domain/entities/report.entity';

/** A Safe as every report route shows it: a fetched Safe's fields or null. */
export function toReportSafe(safe: MonthEndSafe): ReportSafe {
  const isFetched = isFetchedSafe(safe);
  return {
    chainId: safe.chainId,
    address: safe.address,
    name: safe.name,
    status: safe.status,
    source: isFetched ? safe.source : null,
    fetchedAt: isFetched ? safe.fetchedAt : null,
    total: isFetched ? safe.total : null,
  };
}
