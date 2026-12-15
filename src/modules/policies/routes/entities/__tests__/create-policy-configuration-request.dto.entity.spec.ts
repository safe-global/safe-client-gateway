// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { Hex } from 'viem';
import { policyConfigurationBuilder } from '#/modules/policies/domain/entities/__tests__/policy-configuration.builder';
import { CreatePolicyConfigurationRequestSchema } from '#/modules/policies/routes/entities/create-policy-configuration-request.dto.entity';

describe('CreatePolicyConfigurationRequestSchema', () => {
  it('should lower-case the safeTxHash', () => {
    const safeTxHash = faker.string.hexadecimal({
      length: 64,
      casing: 'lower',
    }) as Hex;

    const result = CreatePolicyConfigurationRequestSchema.safeParse({
      configurations: [policyConfigurationBuilder().build()],
      safeTxHash: `0x${safeTxHash.slice(2).toUpperCase()}`,
    });

    expect(result.success && result.data.safeTxHash).toBe(safeTxHash);
  });

  it('should reject a safeTxHash that is not 32 bytes', () => {
    const result = CreatePolicyConfigurationRequestSchema.safeParse({
      configurations: [policyConfigurationBuilder().build()],
      safeTxHash: faker.string.hexadecimal({ length: 62 }),
    });

    expect(!result.success && result.error.issues[0].path).toStrictEqual([
      'safeTxHash',
    ]);
  });
});
