// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress, zeroAddress } from 'viem';
import { createCounterfactualSafeDtoBuilder } from '#/modules/counterfactual-safes/routes/entities/__tests__/create-counterfactual-safe.dto.builder';
import { CounterfactualSafeSchema } from '#/modules/counterfactual-safes/routes/entities/counterfactual-safe.dto.entity';

const SENTINEL_OWNER = getAddress('0x0000000000000000000000000000000000000001');

describe('CounterfactualSafeSchema', () => {
  it('should accept a threshold equal to the number of unique owners', () => {
    const safe = createCounterfactualSafeDtoBuilder().build();

    const result = CounterfactualSafeSchema.safeParse({
      ...safe,
      threshold: safe.owners.length,
    });

    expect(result.success).toBe(true);
  });

  it('should reject a threshold above the number of owners', () => {
    const safe = createCounterfactualSafeDtoBuilder().build();

    const result = CounterfactualSafeSchema.safeParse({
      ...safe,
      threshold: safe.owners.length + faker.number.int({ min: 1, max: 5 }),
    });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        message: 'Threshold must not exceed the number of owners',
      }),
    ]);
  });

  it('should reject duplicate owners, whatever their letter case', () => {
    const safe = createCounterfactualSafeDtoBuilder().build();
    const owner = safe.owners[0];

    const result = CounterfactualSafeSchema.safeParse({
      ...safe,
      threshold: 1,
      owners: [owner, owner.toLowerCase()],
    });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({ message: 'Owners must be unique' }),
    ]);
  });

  it.each([
    ['the zero address', (): string => zeroAddress],
    ['the sentinel address', (): string => SENTINEL_OWNER],
  ])('should reject %s as an owner', (_label, getOwner) => {
    const safe = createCounterfactualSafeDtoBuilder().build();

    const result = CounterfactualSafeSchema.safeParse({
      ...safe,
      threshold: 1,
      owners: [...safe.owners, getOwner()],
    });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        message: 'Owners must not include the zero, sentinel or Safe address',
      }),
    ]);
  });

  it('should reject the Safe itself as an owner', () => {
    const safe = createCounterfactualSafeDtoBuilder().build();

    const result = CounterfactualSafeSchema.safeParse({
      ...safe,
      threshold: 1,
      owners: [...safe.owners, safe.address],
    });

    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        message: 'Owners must not include the zero, sentinel or Safe address',
      }),
    ]);
  });
});
