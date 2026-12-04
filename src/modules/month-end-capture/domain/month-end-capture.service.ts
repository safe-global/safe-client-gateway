// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { LogType } from '#/domain/common/entities/log-type.entity';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { ISubscriptionsRepository } from '#/modules/entitlements/domain/subscriptions.repository.interface';
import {
  type MonthEndBalanceRow,
  MonthEndBalanceSource,
  MonthEndBalanceState,
  MonthEndSafeStatus,
  type OpenMonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { IMonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository.interface';
import type { MonthEndCaptureRun } from '#/modules/month-end-capture/domain/entities/month-end-capture-job.entity';
import {
  advanceMonthEnd,
  getOpenSafes,
} from '#/modules/month-end-capture/domain/month-end-advance';
import type { MonthEndSafeResult } from '#/modules/month-end-reading/domain/entities/month-end-read.entity';
import type { MonthEndReadSession } from '#/modules/month-end-reading/domain/month-end-read-session';
import { MonthEndSafeReader } from '#/modules/month-end-reading/domain/month-end-safe-reader';
import { MonthEndWorkspaceSafes } from '#/modules/month-end-reading/domain/month-end-workspace-safes';

/** The counts of one run, logged for the capture monitors. */
export type MonthEndCaptureReport = MonthEndCaptureRun & {
  workspaces: number;
  rowsCreated: number;
  rowsComplete: number;
  rowsIncomplete: number;
  rowsOpen: number;
  rowsFailed: number;
  /** Open rows of earlier periods, closed by this run without a read. */
  rowsClosedLate: number;
  safesUnavailable: number;
  rateLimitedResponses: number;
  durationMs: number;
};

/** What became of one row in a run: its stored state, or why it has none. */
const RowOutcomeState = {
  ...MonthEndBalanceState,
  /** The write failed; the next run tries again. */
  Failed: 'failed',
  /** Another writer closed or removed the row first. */
  ClosedElsewhere: 'closed_elsewhere',
} as const;

type RowOutcomeState = (typeof RowOutcomeState)[keyof typeof RowOutcomeState];

type RowOutcome = {
  state: RowOutcomeState;
  safesUnavailable: number;
};

type CaptureStep = 'create' | 'read' | 'advance';

/**
 * One hourly run of the month-end capture: it creates the missing rows of the
 * period, reads the open Safes of each open row and writes each row once.
 * Every step only does what is still open, so a repeated run is harmless.
 */
@Injectable()
export class MonthEndCaptureService {
  constructor(
    @Inject(ISubscriptionsRepository)
    private readonly subscriptionsRepository: ISubscriptionsRepository,
    private readonly workspaceSafes: MonthEndWorkspaceSafes,
    @Inject(IMonthEndBalancesRepository)
    private readonly monthEndBalancesRepository: IMonthEndBalancesRepository,
    private readonly safeReader: MonthEndSafeReader,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {}

  /**
   * Runs the capture once. It first closes the open rows of earlier periods,
   * whose window has ended. A run that closes and cannot start a read session
   * closes its rows only on the final attempt of its job, so a retry still
   * reads them.
   *
   * @param args.run - What the run does, from the clock
   * @param args.isFinalAttempt - Whether the queue retries the job on failure
   * @returns the counts of the run, also logged
   * @throws when no read session can start
   */
  public async run(args: {
    run: MonthEndCaptureRun;
    isFinalAttempt: boolean;
  }): Promise<MonthEndCaptureReport> {
    const { run } = args;
    const startedAt = Date.now();
    const spaceIds =
      await this.subscriptionsRepository.findSpaceIdsWithActiveSubscription();
    const rowsCreated = run.readsSafes
      ? await this.createMissingRows(run.periodEnd, spaceIds)
      : 0;
    const lateOutcomes = await this.advanceRows({
      ids: await this.monthEndBalancesRepository.findInProgressIdsBefore(
        run.periodEnd,
      ),
      session: null,
      closesRows: true,
    });
    const { session, error } = await this.startSession(run);
    const outcomes = await this.advanceCurrentRows({
      run,
      session,
      hasSessionFailed: error !== null,
      isFinalAttempt: args.isFinalAttempt,
    });
    const report = this.toReport({
      run,
      workspaces: spaceIds.length,
      rowsCreated,
      outcomes: [...lateOutcomes, ...outcomes],
      rowsClosedLate: lateOutcomes.filter(
        ({ state }) => state === RowOutcomeState.Incomplete,
      ).length,
      rateLimitedResponses: session?.rateLimitedResponses ?? 0,
      durationMs: Date.now() - startedAt,
    });
    this.loggingService.info({ type: LogType.MonthEndCaptureRun, ...report });
    if (error) {
      throw error;
    }
    return report;
  }

  /** No session for a run that does not read. */
  private async startSession(
    run: MonthEndCaptureRun,
  ): Promise<{ session: MonthEndReadSession | null; error: Error | null }> {
    if (!run.readsSafes) {
      return { session: null, error: null };
    }
    const { periodEnd } = run;
    try {
      return {
        session: await this.safeReader.startCaptureSession(),
        error: null,
      };
    } catch (error) {
      this.logError({ periodEnd, step: 'read', error });
      return { session: null, error: asError(error) };
    }
  }

  /**
   * Advances the open rows of the run's period. After a failed session start
   * only the final attempt of a closing run touches them, to close them.
   */
  private async advanceCurrentRows(args: {
    run: MonthEndCaptureRun;
    session: MonthEndReadSession | null;
    hasSessionFailed: boolean;
    isFinalAttempt: boolean;
  }): Promise<Array<RowOutcome>> {
    const { run } = args;
    if (args.hasSessionFailed && !(run.closesRows && args.isFinalAttempt)) {
      return [];
    }
    return await this.advanceRows({
      ids: await this.monthEndBalancesRepository.findInProgressIds(
        run.periodEnd,
      ),
      session: args.session,
      closesRows: run.closesRows,
    });
  }

  /** A Workspace whose row fails is logged and created by the next run. */
  private async createMissingRows(
    periodEnd: MonthEndBalanceRow['periodEnd'],
    spaceIds: Array<MonthEndBalanceRow['spaceId']>,
  ): Promise<number> {
    const existing = new Set(
      await this.monthEndBalancesRepository.findSpaceIdsByPeriod(periodEnd),
    );
    let created = 0;
    for (const spaceId of spaceIds.filter((id) => !existing.has(id))) {
      try {
        if (await this.createRow(spaceId, periodEnd)) {
          created++;
        }
      } catch (error) {
        this.logError({ spaceId, periodEnd, step: 'create', error });
      }
    }
    return created;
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
    session: MonthEndReadSession | null;
    closesRows: boolean;
  }): Promise<Array<RowOutcome>> {
    const outcomes: Array<RowOutcome> = [];
    for (const id of args.ids) {
      outcomes.push(await this.advanceRow({ ...args, id }));
    }
    return outcomes;
  }

  /**
   * Reads the open Safes of a row, when there is a session, and writes the
   * result. A row that fails is logged; the next run tries it again.
   */
  private async advanceRow(args: {
    id: MonthEndBalanceRow['id'];
    session: MonthEndReadSession | null;
    closesRows: boolean;
  }): Promise<RowOutcome> {
    try {
      const row = await this.monthEndBalancesRepository.findById(args.id);
      if (!row) {
        return { state: RowOutcomeState.ClosedElsewhere, safesUnavailable: 0 };
      }
      const results = await this.readOpenSafes({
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

  private async readOpenSafes(args: {
    session: MonthEndReadSession | null;
    safes: Array<OpenMonthEndSafe>;
    fiatCode: MonthEndBalanceRow['fiatCode'];
  }): Promise<Array<MonthEndSafeResult>> {
    const { session } = args;
    if (!session) {
      return [];
    }
    return await Promise.all(
      args.safes.map((safe) => session.read({ safe, fiatCode: args.fiatCode })),
    );
  }

  private toReport(args: {
    run: MonthEndCaptureRun;
    workspaces: number;
    rowsCreated: number;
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
