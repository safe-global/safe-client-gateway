// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { maxUint256 } from 'viem';
import { Uint256StringSchema } from '#/validation/entities/schemas/uint256-string.schema';

describe('Uint256StringSchema', () => {
  it.each([
    ['zero', '0'],
    [
      'an integer',
      faker.string.numeric({ length: 13, allowLeadingZeros: false }),
    ],
    ['the maximum uint256', maxUint256.toString()],
  ])('should accept %s', (_label, value) => {
    const result = Uint256StringSchema.safeParse(value);

    expect(result.success && result.data).toBe(value);
  });

  it.each([
    ['a value above the maximum uint256', (maxUint256 + BigInt(1)).toString()],
    ['a value longer than the maximum uint256', `1${maxUint256.toString()}`],
    ['a leading zero', '01'],
    ['a negative value', '-1'],
    ['a decimal', '1.5'],
    ['an exponent', '1e3'],
    ['a hex value', '0x1'],
    ['an empty string', ''],
  ])('should reject %s', (_label, value) => {
    const result = Uint256StringSchema.safeParse(value);

    expect(result.success).toBe(false);
  });
});
