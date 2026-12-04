// SPDX-License-Identifier: FSL-1.1-MIT
export const MONTH_END_CAPTURE_QUEUE = 'month-end-capture';

/** The ID of the job scheduler, which names the jobs it adds after it. */
export const MONTH_END_CAPTURE_SCHEDULER_ID = MONTH_END_CAPTURE_QUEUE;

export const MONTH_END_CAPTURE_JOB_NAME = 'capture';

/** 00:00 UTC on the 1st of each month. */
export const MONTH_END_CAPTURE_SCHEDULE = {
  pattern: '0 0 1 * *',
  tz: 'UTC',
};
