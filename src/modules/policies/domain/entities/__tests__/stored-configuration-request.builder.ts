// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { Hex } from 'viem';
import { Builder, type IBuilder } from '#/__tests__/builder';
import { safePolicyGuardConfigurationBuilder } from '#/modules/policies/domain/entities/__tests__/safe-policy-guard-configuration.builder';
import type { StoredConfigurationRequest } from '#/modules/policies/domain/entities/policy-configuration-request.entity';

/** A stored configuration request as read back, with its Safe transaction. */
export function storedConfigurationRequestBuilder(): IBuilder<StoredConfigurationRequest> {
  const configuration = safePolicyGuardConfigurationBuilder().build();

  return new Builder<StoredConfigurationRequest>()
    .with('chainId', configuration.chainId)
    .with('safeAddress', configuration.safeAddress)
    .with('root', configuration.root)
    .with('configurations', configuration.configurations)
    .with('createdAt', configuration.createdAt)
    .with(
      'safeTxHash',
      faker.string.hexadecimal({ length: 64, casing: 'lower' }) as Hex,
    );
}
