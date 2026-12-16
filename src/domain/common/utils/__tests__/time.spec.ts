// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  addMonths,
  type CalendarMonth,
  getDaysInMonth,
  getPreviousMonth,
  toCalendarMonth,
} from '#/domain/common/utils/time';

function calendarMonthBuilder(): CalendarMonth {
  return {
    year: faker.number.int({ min: 1970, max: 2100 }),
    month: faker.number.int({ min: 1, max: 12 }),
  };
}

describe('month helpers', () => {
  describe('invalid months', () => {
    it.each([0, 13, -1, 1.5, Number.NaN])('throws for month %s', (month) => {
      const value = { year: calendarMonthBuilder().year, month };

      expect(() => getDaysInMonth(value)).toThrow(
        new RangeError(`Invalid month ${month}, expected 1 to 12`),
      );
      expect(() => addMonths(value, 1)).toThrow(
        new RangeError(`Invalid month ${month}, expected 1 to 12`),
      );
      expect(() => getPreviousMonth(value)).toThrow(
        new RangeError(`Invalid month ${month}, expected 1 to 12`),
      );
    });

    it('throws for a non-integer year', () => {
      const value = { year: 2026.5, month: calendarMonthBuilder().month };

      expect(() => getDaysInMonth(value)).toThrow(
        new RangeError('Invalid year 2026.5'),
      );
    });

    it('throws for a non-integer month count', () => {
      expect(() => addMonths(calendarMonthBuilder(), 1.5)).toThrow(
        new RangeError('Invalid month count 1.5'),
      );
    });
  });

  describe('toCalendarMonth', () => {
    it('reads the month in UTC, 1 for January', () => {
      expect(toCalendarMonth(new Date('2027-01-01T00:00:00.000Z'))).toEqual({
        year: 2027,
        month: 1,
      });
      expect(toCalendarMonth(new Date('2026-12-31T23:59:59.999Z'))).toEqual({
        year: 2026,
        month: 12,
      });
    });
  });

  describe('getDaysInMonth', () => {
    it.each([
      [2028, 2, 29],
      [2027, 2, 28],
      [2100, 2, 28],
      [2000, 2, 29],
      [2026, 4, 30],
      [2026, 12, 31],
    ])('gives %s-%s %s days', (year, month, days) => {
      expect(getDaysInMonth({ year, month })).toBe(days);
    });
  });

  describe('getPreviousMonth', () => {
    it('crosses into the year before from January', () => {
      expect(getPreviousMonth({ year: 2027, month: 1 })).toEqual({
        year: 2026,
        month: 12,
      });
    });

    it('stays in the year otherwise', () => {
      expect(getPreviousMonth({ year: 2026, month: 11 })).toEqual({
        year: 2026,
        month: 10,
      });
    });
  });

  describe('addMonths', () => {
    it('crosses into the next year from December', () => {
      expect(addMonths({ year: 2026, month: 12 }, 1)).toEqual({
        year: 2027,
        month: 1,
      });
    });

    it('crosses several years', () => {
      expect(addMonths({ year: 2026, month: 11 }, 26)).toEqual({
        year: 2029,
        month: 1,
      });
      expect(addMonths({ year: 2026, month: 2 }, -26)).toEqual({
        year: 2023,
        month: 12,
      });
    });

    it('comes back to the same month after adding and removing a count', () => {
      const from = calendarMonthBuilder();
      const count = faker.number.int({ min: -120, max: 120 });

      expect(addMonths(addMonths(from, count), -count)).toEqual(from);
    });
  });
});
