// SPDX-License-Identifier: FSL-1.1-MIT
import type { MonthEndSafe } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { isReadSafe } from '#/modules/month-end-balances/domain/helpers/month-end-safe.helpers';
import type { ReportSafe } from '#/modules/reports/domain/entities/report.entity';

/** A Safe as every report route shows it; the fields of a read Safe or null. */
export function toReportSafe(safe: MonthEndSafe): ReportSafe {
  const isRead = isReadSafe(safe);
  return {
    chainId: safe.chainId,
    address: safe.address,
    name: safe.name,
    status: safe.status,
    source: isRead ? safe.source : null,
    fetchedAt: isRead ? safe.fetchedAt : null,
    total: isRead ? safe.total : null,
  };
}
