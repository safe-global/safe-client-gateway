// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { batched } from '#/domain/common/utils/batch';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { ISubscriptionsRepository } from '#/modules/entitlements/domain/subscriptions.repository.interface';
import {
  type CaptureStep,
  MONTH_END_ROW_CREATION_BATCH_SIZE,
  type MonthEndCaptureReport,
  type MonthEndCaptureRun,
  type RowOutcome,
  RowOutcomeState,
} from '#/modules/month-end-balances/domain/capture/entities/month-end-capture-run.entity';
import {
  advanceMonthEnd,
  getOpenSafes,
} from '#/modules/month-end-balances/domain/capture/month-end-advance';
import {
  type MonthEndBalanceRow,
  MonthEndBalanceSource,
  MonthEndSafeStatus,
  type OpenMonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { MonthEndCapturePendingError } from '#/modules/month-end-balances/domain/errors/month-end-capture-pending.error';
import type { MonthEndSafeResult } from '#/modules/month-end-balances/domain/fetching/entities/month-end-fetch.entity';
import type { MonthEndFetchSession } from '#/modules/month-end-balances/domain/fetching/month-end-fetch-session';
import { MonthEndSafeFetcher } from '#/modules/month-end-balances/domain/fetching/month-end-safe-fetcher';
import { MonthEndWorkspaceSafes } from '#/modules/month-end-balances/domain/fetching/month-end-workspace-safes';
import { IMonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository.interface';

/**
 * The month-end capture, run by one job a month and its retries: it creates
 * the missing rows of the period, fetches the open Safes of each open row and
 * writes each row once. Every step only does what is still open, so a retry
 * is harmless.
 */
@Injectable()
export class MonthEndCaptureService {
  constructor(
    @Inject(ISubscriptionsRepository)
    private readonly subscriptionsRepository: ISubscriptionsRepository,
    private readonly workspaceSafes: MonthEndWorkspaceSafes,
    @Inject(IMonthEndBalancesRepository)
    private readonly monthEndBalancesRepository: IMonthEndBalancesRepository,
    private readonly safeFetcher: MonthEndSafeFetcher,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {}

  /**
   * Runs one attempt. It closes the open rows of earlier periods, creates the
   * missing rows of the period and fetches their open Safes; a row closes as
   * complete once all its Safes are fetched. The final attempt closes every
   * row still open as incomplete.
   *
   * @param args.periodEnd - The period to capture
   * @param args.isFinalAttempt - Whether the queue retries the job on failure
   * @returns the counts of the run, also logged
   * @throws when no fetch session can start, or {@link
   *   MonthEndCapturePendingError} when Safes are left to fetch; never on the
   *   final attempt
   */
  public async run(args: MonthEndCaptureRun): Promise<MonthEndCaptureReport> {
    const startedAt = Date.now();
    const lateOutcomes = await this.advanceRows({
      ids: await this.monthEndBalancesRepository.findInProgressIdsBefore(
        args.periodEnd,
      ),
      session: null,
      closesRows: true,
    });
    const spaceIds =
      await this.subscriptionsRepository.findSpaceIdsWithActiveSubscription();
    const created = await this.createMissingRows(args.periodEnd, spaceIds);
    const { session, error } = await this.startSession(args.periodEnd);
    const outcomes =
      error && !args.isFinalAttempt
        ? []
        : await this.advanceRows({
            ids: await this.monthEndBalancesRepository.findInProgressIds(
              args.periodEnd,
            ),
            session,
            closesRows: args.isFinalAttempt,
          });
    const report = this.toReport({
      run: args,
      workspaces: spaceIds.length,
      ...created,
      outcomes: [...lateOutcomes, ...outcomes],
      rowsClosedLate: lateOutcomes.filter(
        ({ state }) => state === RowOutcomeState.Incomplete,
      ).length,
      rateLimitedResponses: session?.rateLimitedResponses ?? 0,
      durationMs: Date.now() - startedAt,
    });
    this.loggingService.info({ type: LogType.MonthEndCaptureRun, ...report });
    if (args.isFinalAttempt) {
      return report;
    }
    if (error) {
      throw error;
    }
    const pending = report.rowsOpen + report.rowsFailed + report.rowsNotCreated;
    if (pending > 0) {
      throw new MonthEndCapturePendingError(
        `${pending} month ends of ${args.periodEnd} are still open`,
      );
    }
    return report;
  }

  private async startSession(
    periodEnd: MonthEndBalanceRow['periodEnd'],
  ): Promise<{ session: MonthEndFetchSession | null; error: Error | null }> {
    try {
      return {
        session: await this.safeFetcher.startCaptureSession(),
        error: null,
      };
    } catch (error) {
      this.logError({ periodEnd, step: 'fetch', error });
      return { session: null, error: asError(error) };
    }
  }

  /** A Workspace whose row fails is logged and created by the next attempt. */
  private async createMissingRows(
    periodEnd: MonthEndBalanceRow['periodEnd'],
    spaceIds: Array<MonthEndBalanceRow['spaceId']>,
  ): Promise<{ rowsCreated: number; rowsNotCreated: number }> {
    const existing = new Set(
      await this.monthEndBalancesRepository.findSpaceIdsByPeriod(periodEnd),
    );
    const missing = spaceIds.filter((id) => !existing.has(id));
    const results = await batched(
      missing,
      MONTH_END_ROW_CREATION_BATCH_SIZE,
      (spaceId) => this.createRow(spaceId, periodEnd),
    );
    let rowsCreated = 0;
    let rowsNotCreated = 0;
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        rowsNotCreated++;
        this.logError({
          spaceId: missing[index],
          periodEnd,
          step: 'create',
          error: result.reason,
        });
      } else if (result.value) {
        rowsCreated++;
      }
    });
    return { rowsCreated, rowsNotCreated };
  }

  private async createRow(
    spaceId: MonthEndBalanceRow['spaceId'],
    periodEnd: MonthEndBalanceRow['periodEnd'],
  ): Promise<boolean> {
    const { fiatCode, safes } = await this.workspaceSafes.find(spaceId);
    return await this.monthEndBalancesRepository.createInProgress({
      spaceId,
      periodEnd,
      fiatCode,
      source: MonthEndBalanceSource.Zerion,
      capturedAt: new Date(),
      safes,
    });
  }

  private async advanceRows(args: {
    ids: Array<MonthEndBalanceRow['id']>;
    session: MonthEndFetchSession | null;
    closesRows: boolean;
  }): Promise<Array<RowOutcome>> {
    const outcomes: Array<RowOutcome> = [];
    for (const id of args.ids) {
      outcomes.push(await this.advanceRow({ ...args, id }));
    }
    return outcomes;
  }

  /**
   * Fetches the open Safes of a row, when there is a session, and writes the
   * result. A row that fails is logged; the next attempt tries it again.
   */
  private async advanceRow(args: {
    id: MonthEndBalanceRow['id'];
    session: MonthEndFetchSession | null;
    closesRows: boolean;
  }): Promise<RowOutcome> {
    try {
      const row = await this.monthEndBalancesRepository.findById(args.id);
      if (!row) {
        return { state: RowOutcomeState.ClosedElsewhere, safesUnavailable: 0 };
      }
      const results = await this.fetchOpenSafes({
        session: args.session,
        safes: getOpenSafes(row),
        fiatCode: row.fiatCode,
      });
      const saved = await this.monthEndBalancesRepository.advanceInProgress({
        id: args.id,
        advance: (current) =>
          advanceMonthEnd({
            current,
            results,
            closesRows: args.closesRows,
            now: new Date(),
          }),
      });
      return {
        state: saved?.state ?? RowOutcomeState.ClosedElsewhere,
        safesUnavailable: results.filter(
          (result) => result.status === MonthEndSafeStatus.Unavailable,
        ).length,
      };
    } catch (error) {
      this.logError({ rowId: args.id, step: 'advance', error });
      return { state: RowOutcomeState.Failed, safesUnavailable: 0 };
    }
  }

  private async fetchOpenSafes(args: {
    session: MonthEndFetchSession | null;
    safes: Array<OpenMonthEndSafe>;
    fiatCode: MonthEndBalanceRow['fiatCode'];
  }): Promise<Array<MonthEndSafeResult>> {
    const { session } = args;
    if (!session) {
      return [];
    }
    return await Promise.all(
      args.safes.map((safe) =>
        session.fetch({ safe, fiatCode: args.fiatCode }),
      ),
    );
  }

  private toReport(args: {
    run: MonthEndCaptureRun;
    workspaces: number;
    rowsCreated: number;
    rowsNotCreated: number;
    outcomes: Array<RowOutcome>;
    rowsClosedLate: number;
    rateLimitedResponses: number;
    durationMs: number;
  }): MonthEndCaptureReport {
    const count = (state: RowOutcome['state']): number =>
      args.outcomes.filter((outcome) => outcome.state === state).length;
    return {
      ...args.run,
      workspaces: args.workspaces,
      rowsCreated: args.rowsCreated,
      rowsNotCreated: args.rowsNotCreated,
      rowsComplete: count(RowOutcomeState.Complete),
      rowsIncomplete: count(RowOutcomeState.Incomplete),
      rowsOpen: count(RowOutcomeState.InProgress),
      rowsFailed: count(RowOutcomeState.Failed),
      rowsClosedLate: args.rowsClosedLate,
      safesUnavailable: args.outcomes.reduce(
        (sum, outcome) => sum + outcome.safesUnavailable,
        0,
      ),
      rateLimitedResponses: args.rateLimitedResponses,
      durationMs: args.durationMs,
    };
  }

  /** Logs the error name only: a message can hold an address. */
  private logError(args: {
    spaceId?: MonthEndBalanceRow['spaceId'];
    rowId?: MonthEndBalanceRow['id'];
    periodEnd?: MonthEndBalanceRow['periodEnd'];
    step: CaptureStep;
    error: unknown;
  }): void {
    this.loggingService.error({
      type: LogType.MonthEndCaptureError,
      event: `Month end ${args.step} failed`,
      spaceId: args.spaceId,
      rowId: args.rowId,
      periodEnd: args.periodEnd,
      errorName: asError(args.error).name,
    });
  }
}
