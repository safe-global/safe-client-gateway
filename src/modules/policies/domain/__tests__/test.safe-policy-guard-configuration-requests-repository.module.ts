// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';

/**
 * Test module that overrides
 * {@link SafePolicyGuardConfigurationRequestsRepositoryModule} for specs that
 * build their module without a database.
 */
@Module({
  providers: [
    {
      provide: ISafePolicyGuardConfigurationRequestsRepository,
      useFactory: (): MockedObject<
        Pick<
          ISafePolicyGuardConfigurationRequestsRepository,
          'deleteByTransaction'
        >
      > => ({
        deleteByTransaction: vi.fn().mockResolvedValue(undefined),
      }),
    },
  ],
  exports: [ISafePolicyGuardConfigurationRequestsRepository],
})
export class TestSafePolicyGuardConfigurationRequestsRepositoryModule {}
