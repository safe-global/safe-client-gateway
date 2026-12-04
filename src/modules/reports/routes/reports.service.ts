// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import { NoActiveSubscriptionError } from '#/modules/entitlements/domain/errors/no-active-subscription.error';
import { hasLiveSubscription } from '#/modules/entitlements/domain/live-subscription.helper';
import { ISubscriptionsRepository } from '#/modules/entitlements/domain/subscriptions.repository.interface';
import {
  getPreviousPeriodEnd,
  toPeriodEnd,
} from '#/modules/month-end-balances/domain/helpers/period-end.helpers';
import { IMonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository.interface';
import { AssetGroups } from '#/modules/reports/domain/asset-groups';
import type {
  Report,
  ReportStatement,
  ReportSummary,
} from '#/modules/reports/domain/entities/report.entity';
import {
  NOW_PERIOD,
  type ReportPeriod,
} from '#/modules/reports/domain/entities/report-period.entity';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';
import { LiveReportReader } from '#/modules/reports/domain/live-report.reader';
import { buildReportBreakdown } from '#/modules/reports/domain/report-breakdown';
import {
  findNewestComplete,
  LISTED_PERIODS,
  summarizePeriods,
  toSnapshot,
  toSnapshotTotals,
  toStatement,
  toSummary,
} from '#/modules/reports/domain/report-summaries';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import { assertMember } from '#/modules/spaces/domain/space-assert.utils';
import { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';

type ReportRequest = {
  spaceId: Space['id'];
  authPayload: AuthPayload;
};

type PeriodRequest = ReportRequest & { period: ReportPeriod };

@Injectable()
export class ReportsService {
  public constructor(
    @Inject(IMembersRepository)
    private readonly membersRepository: IMembersRepository,
    @Inject(ISubscriptionsRepository)
    private readonly subscriptionsRepository: ISubscriptionsRepository,
    @Inject(IMonthEndBalancesRepository)
    private readonly monthEndBalancesRepository: IMonthEndBalancesRepository,
    private readonly liveReportReader: LiveReportReader,
    private readonly assetGroups: AssetGroups,
  ) {}

  /**
   * `now` and the newest month ends, each with its change.
   *
   * @param args.spaceId - The Workspace ID
   * @param args.authPayload - The caller
   * @throws {UnauthorizedException} when the caller is not signed in
   * @throws {HttpExceptionNoLog} 403 when the caller is not an active member
   * @throws {NoActiveSubscriptionError} 403 when the Workspace has no active
   *   or trialing subscription
   */
  public async getReports(
    args: ReportRequest,
  ): Promise<{ now: ReportSummary; periods: Array<ReportSummary> }> {
    await this.assertAccess(args);
    const [now, rows] = await Promise.all([
      this.liveReportReader.read(args.spaceId),
      this.monthEndBalancesRepository.findSummariesBySpaceId({
        spaceId: args.spaceId,
        limit: LISTED_PERIODS + 1,
      }),
    ]);
    const newestComplete = findNewestComplete(rows);
    return {
      now: toSummary(
        now,
        newestComplete ? toSnapshotTotals(newestComplete) : null,
      ),
      periods: summarizePeriods(rows),
    };
  }

  /**
   * The period with its totals by Safe, by network and by asset, and the
   * changes against the period before.
   *
   * @param args.spaceId - The Workspace ID
   * @param args.period - A month as YYYY-MM, or `now`
   * @param args.authPayload - The caller
   * @throws {UnauthorizedException} when the caller is not signed in
   * @throws {HttpExceptionNoLog} 403 when the caller is not an active member,
   *   404 when the Workspace has no month end for the period
   * @throws {NoActiveSubscriptionError} 403 when the Workspace has no active
   *   or trialing subscription
   */
  public async getReport(args: PeriodRequest): Promise<Report> {
    await this.assertAccess(args);
    const current = await this.getSnapshot(args);
    const previous = await this.findPreviousSnapshot({
      spaceId: args.spaceId,
      current,
    });
    return {
      ...toSummary(current, previous),
      ...buildReportBreakdown({
        current,
        previous,
        assetGroups: this.assetGroups,
      }),
    };
  }

  /**
   * Every holding of the period, grouped by Safe.
   *
   * @param args.spaceId - The Workspace ID
   * @param args.period - A month as YYYY-MM, or `now`
   * @param args.authPayload - The caller
   * @throws {UnauthorizedException} when the caller is not signed in
   * @throws {HttpExceptionNoLog} 403 when the caller is not an active member,
   *   404 when the Workspace has no month end for the period
   * @throws {NoActiveSubscriptionError} 403 when the Workspace has no active
   *   or trialing subscription
   */
  public async getStatement(args: PeriodRequest): Promise<ReportStatement> {
    await this.assertAccess(args);
    return toStatement(await this.getSnapshot(args));
  }

  private async assertAccess(args: ReportRequest): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertMember(this.membersRepository, args.spaceId, userId);
    if (
      !(await hasLiveSubscription(this.subscriptionsRepository, args.spaceId))
    ) {
      throw new NoActiveSubscriptionError();
    }
  }

  /** @throws 404 when the Workspace has no row for the month */
  private async getSnapshot(args: PeriodRequest): Promise<ReportSnapshot> {
    if (args.period === NOW_PERIOD) {
      return await this.liveReportReader.read(args.spaceId);
    }
    const row = await this.monthEndBalancesRepository.findBySpaceIdAndPeriod({
      spaceId: args.spaceId,
      periodEnd: toPeriodEnd(args.period),
    });
    if (!row) {
      throw new HttpExceptionNoLog(
        'No report for this period',
        HttpStatus.NOT_FOUND,
      );
    }
    return toSnapshot(row);
  }

  /**
   * The month before a month end, or the newest complete month end for
   * `now`; null when there is none.
   */
  private async findPreviousSnapshot(args: {
    spaceId: Space['id'];
    current: ReportSnapshot;
  }): Promise<ReportSnapshot | null> {
    const periodEnd = args.current.periodEnd
      ? getPreviousPeriodEnd(args.current.periodEnd)
      : await this.findNewestCompletePeriodEnd(args.spaceId);
    if (periodEnd === null) {
      return null;
    }
    const row = await this.monthEndBalancesRepository.findBySpaceIdAndPeriod({
      spaceId: args.spaceId,
      periodEnd,
    });
    return row ? toSnapshot(row) : null;
  }

  private async findNewestCompletePeriodEnd(
    spaceId: Space['id'],
  ): Promise<string | null> {
    const rows = await this.monthEndBalancesRepository.findSummariesBySpaceId({
      spaceId,
      limit: LISTED_PERIODS + 1,
    });
    return findNewestComplete(rows)?.periodEnd ?? null;
  }
}
