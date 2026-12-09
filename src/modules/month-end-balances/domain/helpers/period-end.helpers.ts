// SPDX-License-Identifier: FSL-1.1-MIT
import { getLastDayOfMonth } from '#/domain/common/utils/time';

/**
 * The last day of a month, as a row stores its period, such as `2026-11-30`.
 *
 * @param year - The year
 * @param month - The month, 1 for January; 0 is December of the year before
 */
function getMonthEnd(year: number, month: number): string {
  return getLastDayOfMonth(year, month - 1)
    .toISOString()
    .slice(0, 10);
}

/** The period that ended last before `date`: the end of the month before it. */
export function getPeriodEndBefore(date: Date): string {
  return getMonthEnd(date.getUTCFullYear(), date.getUTCMonth());
}

/** `2026-11` becomes `2026-11-30`. */
export function toPeriodEnd(period: string): string {
  const [year, month] = period.split('-').map(Number);
  return getMonthEnd(year, month);
}

/** `2026-11-30` becomes `2026-11`. */
export function toPeriod(periodEnd: string): string {
  return periodEnd.slice(0, 7);
}

/** The end of the month before, such as `2026-10-31` for `2026-11-30`. */
export function getPreviousPeriodEnd(periodEnd: string): string {
  const [year, month] = periodEnd.split('-').map(Number);
  return getMonthEnd(year, month - 1);
}
