// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import {
  type MonthEndBalanceRow,
  MonthEndBalanceState,
  type MonthEndSafeIdentity,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { MonthEndSafeFetcher } from '#/modules/month-end-balances/domain/fetching/month-end-safe-fetcher';
import { MonthEndWorkspaceSafes } from '#/modules/month-end-balances/domain/fetching/month-end-workspace-safes';
import { summarizeSafes } from '#/modules/month-end-balances/domain/helpers/month-end-safe.helpers';
import { NOW_PERIOD } from '#/modules/reports/domain/entities/report-period.entity';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';

/**
 * The `now` period: the Workspace fetched live, in the shape a month end
 * stores. The Redis rate limit of the routes bounds the upstream load.
 */
@Injectable()
export class LiveReportFetcher {
  private readonly maxConcurrentRequests: number;

  constructor(
    private readonly workspaceSafes: MonthEndWorkspaceSafes,
    private readonly safeFetcher: MonthEndSafeFetcher,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
  ) {
    this.maxConcurrentRequests = configurationService.getOrThrow<number>(
      'reports.live.maxConcurrentRequests',
    );
  }

  /**
   * Fetches the Workspace in its current currency. Stores nothing; a Safe
   * that fails to fetch is unavailable.
   *
   * @param spaceId - The Workspace ID
   * @throws when the Workspace settings, Safes or chains cannot be read
   */
  public async fetch(
    spaceId: MonthEndBalanceRow['spaceId'],
  ): Promise<ReportSnapshot> {
    const { fiatCode, safes } = await this.workspaceSafes.find(spaceId);
    return await this.fetchSafes({ fiatCode, safes });
  }

  private async fetchSafes(args: {
    fiatCode: string;
    safes: Array<MonthEndSafeIdentity>;
  }): Promise<ReportSnapshot> {
    const session = await this.safeFetcher.startLiveSession({
      maxConcurrentRequests: this.maxConcurrentRequests,
    });
    const capturedAt = new Date();
    const results = await Promise.all(
      args.safes.map((safe) =>
        session.fetch({ safe, fiatCode: args.fiatCode }),
      ),
    );
    const { isComplete, total } = summarizeSafes(results);
    // Without the Zerion chains no Safe has its positions: not comparable.
    const isWhole = isComplete && !session.isMissingZerionChains;
    return {
      period: NOW_PERIOD,
      periodEnd: null,
      state: isWhole
        ? MonthEndBalanceState.Complete
        : MonthEndBalanceState.Incomplete,
      fiatCode: args.fiatCode,
      total,
      safeCount: results.length,
      capturedAt,
      closedAt: capturedAt,
      safes: results,
    };
  }
}
