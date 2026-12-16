// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type CalendarMonth,
  getDaysInMonth,
  getPreviousMonth,
  toCalendarMonth,
} from '#/domain/common/utils/time';

/** The last day of a month, as a row stores its period, such as `2026-11-30`. */
function getMonthEnd(value: CalendarMonth): string {
  const year = String(value.year).padStart(4, '0');
  const month = String(value.month).padStart(2, '0');
  const day = String(getDaysInMonth(value)).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** `2026-11` or `2026-11-30` becomes November 2026. */
function parseMonth(value: string): CalendarMonth {
  const [year, month] = value.split('-').map(Number);
  return { year, month };
}

/** The period that ended last before `date`: the end of the month before it. */
export function getPeriodEndBefore(date: Date): string {
  return getMonthEnd(getPreviousMonth(toCalendarMonth(date)));
}

/** `2026-11` becomes `2026-11-30`. */
export function toPeriodEnd(period: string): string {
  return getMonthEnd(parseMonth(period));
}

/** `2026-11-30` becomes `2026-11`. */
export function toPeriod(periodEnd: string): string {
  return periodEnd.slice(0, 7);
}

/** The end of the month before, such as `2026-10-31` for `2026-11-30`. */
export function getPreviousPeriodEnd(periodEnd: string): string {
  return getMonthEnd(getPreviousMonth(parseMonth(periodEnd)));
}
