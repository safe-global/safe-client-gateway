// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type MonthEndBalanceRow,
  MonthEndBalanceState,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';

/** How many rows a run creates at once. */
export const MONTH_END_ROW_CREATION_BATCH_SIZE = 10;

/** What one run captures. */
export type MonthEndCaptureRun = {
  /** The period that ended at 00:00 UTC on the 1st, such as `2026-11-30`. */
  periodEnd: MonthEndBalanceRow['periodEnd'];
  /** Whether the queue retries the job if this run throws. */
  isFinalAttempt: boolean;
};

/** The counts of one run, logged for the capture monitors. */
export type MonthEndCaptureReport = MonthEndCaptureRun & {
  workspaces: number;
  rowsCreated: number;
  /** Rows whose Workspace could not be read; the next attempt creates them. */
  rowsNotCreated: number;
  rowsComplete: number;
  rowsIncomplete: number;
  rowsOpen: number;
  rowsFailed: number;
  /** Open rows of earlier periods, closed by this run without a fetch. */
  rowsClosedLate: number;
  safesUnavailable: number;
  rateLimitedResponses: number;
  durationMs: number;
};

/** What became of one row in a run: its stored state, or why it has none. */
export const RowOutcomeState = {
  ...MonthEndBalanceState,
  /** The write failed; the next attempt tries again. */
  Failed: 'failed',
  /** Another writer closed or removed the row first. */
  ClosedElsewhere: 'closed_elsewhere',
} as const;

export type RowOutcomeState =
  (typeof RowOutcomeState)[keyof typeof RowOutcomeState];

export type RowOutcome = {
  state: RowOutcomeState;
  safesUnavailable: number;
};

export type CaptureStep = 'create' | 'fetch' | 'advance';
