// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  compareFiat,
  sumFiat,
} from '#/modules/workspace-reports/domain/fiat-decimal';

describe('fiat-decimal', () => {
  describe('sumFiat', () => {
    it('adds without float drift', () => {
      // 0.1 + 0.2 is 0.30000000000000004 in floating point.
      expect(sumFiat(['0.1', '0.2'])).toBe('0.3');
    });

    it('adds values of different scales', () => {
      expect(sumFiat(['1423125', '0.005', '12.5'])).toBe('1423137.505');
    });

    it('subtracts negative values, such as loans', () => {
      expect(sumFiat(['100.25', '-40.5'])).toBe('59.75');
      expect(sumFiat(['10', '-40.5'])).toBe('-30.5');
    });

    it('returns 0 for no values and for values that cancel out', () => {
      expect(sumFiat([])).toBe('0');
      expect(sumFiat(['12.30', '-12.3'])).toBe('0');
    });

    it('keeps small fractions', () => {
      expect(sumFiat(['0.000000000000000001', '0.000000000000000002'])).toBe(
        '0.000000000000000003',
      );
    });

    it('matches the integer sum for whole values', () => {
      const values = faker.helpers.multiple(
        () => faker.number.int({ min: -1_000_000, max: 1_000_000 }),
        { count: { min: 1, max: 20 } },
      );

      expect(sumFiat(values.map(String))).toBe(
        String(values.reduce((sum, value) => sum + value, 0)),
      );
    });

    it('throws on a value that is not a plain decimal', () => {
      expect(() => sumFiat(['1e-7'])).toThrow('Not a fiat decimal: 1e-7');
    });
  });

  describe('compareFiat', () => {
    it('orders values numerically, not as strings', () => {
      expect(compareFiat('9', '10')).toBe(-1);
      expect(compareFiat('10.01', '10.001')).toBe(1);
      expect(compareFiat('-5', '1')).toBe(-1);
      expect(compareFiat('2.50', '2.5')).toBe(0);
    });
  });
});
