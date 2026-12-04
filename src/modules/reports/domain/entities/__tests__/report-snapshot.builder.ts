// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { Builder, type IBuilder } from '#/__tests__/builder';
import { MonthEndBalanceState } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  getPeriodEndBefore,
  toPeriod,
} from '#/modules/month-end-balances/domain/helpers/period-end.helpers';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';

/** A complete month end without Safes. */
export function reportSnapshotBuilder(): IBuilder<ReportSnapshot> {
  const periodEnd = getPeriodEndBefore(faker.date.past());
  const capturedAt = faker.date.recent();
  return new Builder<ReportSnapshot>()
    .with('period', toPeriod(periodEnd))
    .with('periodEnd', periodEnd)
    .with('state', MonthEndBalanceState.Complete)
    .with('fiatCode', faker.finance.currencyCode())
    .with('total', '0')
    .with('safeCount', 0)
    .with('capturedAt', capturedAt)
    .with('closedAt', capturedAt)
    .with('safes', []);
}
