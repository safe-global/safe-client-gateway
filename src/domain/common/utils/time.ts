// SPDX-License-Identifier: FSL-1.1-MIT

// Beyond this the epoch is not a representable `Date` (ECMAScript time range).
const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;

export function getMillisecondsUntil(date: Date): number {
  return date.getTime() - Date.now();
}

export function getSecondsUntil(date: Date): number {
  return Math.floor(getMillisecondsUntil(date) / 1_000);
}

export const toSecondsTimestamp = (date: Date): number => {
  return Math.floor(date.getTime() / 1_000);
};

/**
 * Inverse of {@link toSecondsTimestamp}: `null` for an absent timestamp, and
 * for one no `Date` can hold, so an out-of-range upstream epoch surfaces as a
 * missing value rather than an `Invalid Date` reaching the caller.
 */
export const fromSecondsTimestamp = (
  seconds: number | null | undefined,
): Date | null => {
  if (seconds == null || !Number.isFinite(seconds)) {
    return null;
  }
  const milliseconds = seconds * 1_000;
  return Math.abs(milliseconds) > MAX_TIMESTAMP_MS
    ? null
    : new Date(milliseconds);
};

const MONTHS_IN_YEAR = 12;

/** A month of a year: `month` is 1 for January to 12 for December. */
export type CalendarMonth = { year: number; month: number };

/** @throws RangeError naming the value, for a non-integer year or a month outside 1 to 12 */
function assertCalendarMonth(value: CalendarMonth): void {
  if (!Number.isInteger(value.year)) {
    throw new RangeError(`Invalid year ${value.year}`);
  }
  if (
    !Number.isInteger(value.month) ||
    value.month < 1 ||
    value.month > MONTHS_IN_YEAR
  ) {
    throw new RangeError(`Invalid month ${value.month}, expected 1 to 12`);
  }
}

/** The month of `date` in UTC. */
export function toCalendarMonth(date: Date): CalendarMonth {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

/** The number of days of a month, such as 29 for February 2028. */
export function getDaysInMonth(value: CalendarMonth): number {
  assertCalendarMonth(value);
  // Day 0 of the next month is the last day of this one.
  return new Date(Date.UTC(value.year, value.month, 0)).getUTCDate();
}

/**
 * The month `count` months after `from`, changing the year when it crosses
 * one: December 2026 plus 1 is January 2027. A negative `count` goes back.
 *
 * @throws RangeError for an invalid month or a non-integer `count`
 */
export function addMonths(from: CalendarMonth, count: number): CalendarMonth {
  assertCalendarMonth(from);
  if (!Number.isInteger(count)) {
    throw new RangeError(`Invalid month count ${count}`);
  }
  const index = from.year * MONTHS_IN_YEAR + (from.month - 1) + count;
  return {
    year: Math.floor(index / MONTHS_IN_YEAR),
    month: (((index % MONTHS_IN_YEAR) + MONTHS_IN_YEAR) % MONTHS_IN_YEAR) + 1,
  };
}

/** The month before, such as December 2026 for January 2027. */
export function getPreviousMonth(value: CalendarMonth): CalendarMonth {
  return addMonths(value, -1);
}
