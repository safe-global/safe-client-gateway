// SPDX-License-Identifier: FSL-1.1-MIT
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { ReportPeriod } from '#/modules/reports/domain/entities/report-period.entity';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';

/** A request for the reports of a Workspace. */
export type ReportRequest = {
  spaceId: Space['id'];
  authPayload: AuthPayload;
};

/** A request for one period of the reports of a Workspace. */
export type PeriodRequest = ReportRequest & { period: ReportPeriod };
