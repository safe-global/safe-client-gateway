// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { policyConfigurationBuilder } from '#/modules/policies/domain/entities/__tests__/policy-configuration.builder';
import { CreatePolicyConfigurationRequestSchema } from '#/modules/policies/routes/entities/create-policy-configuration-request.dto.entity';

describe('CreatePolicyConfigurationRequestSchema', () => {
  it('should lower-case the safeTxHash', () => {
    const hash = faker.string.hexadecimal({
      length: 64,
      casing: 'upper',
      prefix: '',
    });

    const { safeTxHash } = CreatePolicyConfigurationRequestSchema.parse({
      configurations: [policyConfigurationBuilder().build()],
      safeTxHash: `0x${hash}`,
    });

    expect(safeTxHash).toBe(`0x${hash.toLowerCase()}`);
  });
});
