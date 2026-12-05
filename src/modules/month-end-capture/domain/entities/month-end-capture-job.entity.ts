// SPDX-License-Identifier: FSL-1.1-MIT
import { getPeriodEndBefore } from '#/modules/month-end-balances/domain/helpers/period-end.helpers';

export const MONTH_END_CAPTURE_QUEUE = 'month-end-capture';

/** Each job advances the open rows of the period. */
export const MONTH_END_CAPTURE_JOB_NAME = 'advance';

/**
 * The hour (UTC) of the last read on the 1st, which also closes the open
 * rows. Every later hour of the 1st only closes what is still open.
 */
export const MONTH_END_LAST_READ_HOUR = 6;

/** What one run does; always derived from the clock, never from a job. */
export type MonthEndCaptureRun = {
  /** The period that ended at 00:00 UTC on the 1st, such as `2026-11-30`. */
  periodEnd: string;
  /** From 00:00 to the last read: create the missing rows, read the Safes. */
  readsSafes: boolean;
  /** From the last read on: close every row the run leaves open. */
  closesRows: boolean;
};

/**
 * The run of the capture window at `now`. The window is the 1st of a month,
 * UTC: hourly reads until {@link MONTH_END_LAST_READ_HOUR}, which reads and
 * closes, then hourly closes of what a failed or late run left open. Every
 * pod computes the same job ID for the same hour, so the queue keeps one job
 * per run.
 *
 * @param now - The current time
 * @returns the job ID and the run, or null outside the window
 */
export function getMonthEndCaptureRun(
  now: Date,
): { jobId: string; run: MonthEndCaptureRun } | null {
  if (now.getUTCDate() !== 1) {
    return null;
  }
  // BullMQ refuses a custom job ID with a `:` unless it splits into 3 parts.
  const hour = now.toISOString().slice(0, 13);
  const utcHour = now.getUTCHours();
  return {
    jobId: `${MONTH_END_CAPTURE_QUEUE}-${hour}`,
    run: {
      periodEnd: getPeriodEndBefore(now),
      readsSafes: utcHour <= MONTH_END_LAST_READ_HOUR,
      closesRows: utcHour >= MONTH_END_LAST_READ_HOUR,
    },
  };
}
