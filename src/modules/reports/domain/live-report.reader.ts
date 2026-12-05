// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import {
  type MonthEndBalanceRow,
  MonthEndBalanceState,
  type MonthEndSafeIdentity,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { summarizeSafes } from '#/modules/month-end-balances/domain/helpers/month-end-safe.helpers';
import { MonthEndSafeReader } from '#/modules/month-end-reading/domain/month-end-safe-reader';
import { MonthEndWorkspaceSafes } from '#/modules/month-end-reading/domain/month-end-workspace-safes';
import { NOW_PERIOD } from '#/modules/reports/domain/entities/report-period.entity';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';

type CachedSnapshot = {
  expiresAtMs: number;
  snapshot: Promise<ReportSnapshot>;
};

/**
 * The `now` period: the Workspace read live, in the shape a month end stores.
 * A read is kept in this process for a short TTL per Workspace and currency,
 * and shared by the requests that arrive while it runs, so repeated page
 * views do not each spend upstream requests.
 *
 * Accepted trade-offs: the cache lives in each pod, so every pod reads once
 * per TTL, and the Redis rate limit of the routes bounds the load across
 * pods. For up to the TTL, a Safe added to the Workspace is missing from
 * `now`, and a read with some Safes unavailable is served as is.
 */
@Injectable()
export class LiveReportReader {
  private readonly cacheTtlMs: number;
  private readonly maxConcurrentRequests: number;
  private readonly cache = new Map<string, CachedSnapshot>();

  constructor(
    private readonly workspaceSafes: MonthEndWorkspaceSafes,
    private readonly safeReader: MonthEndSafeReader,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
  ) {
    this.cacheTtlMs =
      configurationService.getOrThrow<number>('reports.live.cacheTtlSeconds') *
      1_000;
    this.maxConcurrentRequests = configurationService.getOrThrow<number>(
      'reports.live.maxConcurrentRequests',
    );
  }

  /**
   * Reads the Workspace in its current currency. Stores nothing; a Safe that
   * fails to read is unavailable.
   *
   * @param spaceId - The Workspace ID
   * @throws when the Workspace settings, Safes or chains cannot be read
   */
  public async read(
    spaceId: MonthEndBalanceRow['spaceId'],
  ): Promise<ReportSnapshot> {
    const { fiatCode, safes } = await this.workspaceSafes.find(spaceId);
    const key = `${spaceId}:${fiatCode}`;
    const nowMs = Date.now();
    this.removeExpired(nowMs);
    const cached = this.cache.get(key);
    if (cached) {
      return await cached.snapshot;
    }
    const snapshot = this.readSafes({ fiatCode, safes });
    this.cache.set(key, { expiresAtMs: nowMs + this.cacheTtlMs, snapshot });
    // A failed read is not kept, so the next request reads again; a newer
    // entry under the same key stays.
    snapshot.catch(() => {
      if (this.cache.get(key)?.snapshot === snapshot) {
        this.cache.delete(key);
      }
    });
    return await snapshot;
  }

  private removeExpired(nowMs: number): void {
    for (const [key, { expiresAtMs }] of this.cache) {
      if (expiresAtMs <= nowMs) {
        this.cache.delete(key);
      }
    }
  }

  private async readSafes(args: {
    fiatCode: string;
    safes: Array<MonthEndSafeIdentity>;
  }): Promise<ReportSnapshot> {
    const session = await this.safeReader.startLiveSession({
      maxConcurrentRequests: this.maxConcurrentRequests,
    });
    const capturedAt = new Date();
    const results = await Promise.all(
      args.safes.map((safe) => session.read({ safe, fiatCode: args.fiatCode })),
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
