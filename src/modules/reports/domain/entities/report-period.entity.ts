// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';

export const NOW_PERIOD = 'now';

/** A month that ended, such as `2026-11`. */
export const MonthPeriodSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected a month as YYYY-MM');

/** A month as YYYY-MM, or `now` for the live balances. */
export const ReportPeriodSchema = z.union([
  z.literal(NOW_PERIOD),
  MonthPeriodSchema,
]);

export type ReportPeriod = z.infer<typeof ReportPeriodSchema>;
