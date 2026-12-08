// SPDX-License-Identifier: FSL-1.1-MIT
export const MONTH_END_CAPTURE_QUEUE = 'month-end-capture';

/** The ID of the job scheduler, which names the jobs it adds after it. */
export const MONTH_END_CAPTURE_SCHEDULER_ID = MONTH_END_CAPTURE_QUEUE;

export const MONTH_END_CAPTURE_JOB_NAME = 'capture';

/** STAGING TEST ONLY, never merge: every 30 minutes instead of 00:00 UTC on the 1st. */
export const MONTH_END_CAPTURE_SCHEDULE = {
  pattern: '*/30 * * * *',
  tz: 'UTC',
};
