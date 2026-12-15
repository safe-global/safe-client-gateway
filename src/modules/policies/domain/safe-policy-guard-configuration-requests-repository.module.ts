// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgresDatabaseModuleV2 } from '#/datasources/db/v2/postgres-database.module';
import { KmsEncryptionModule } from '#/datasources/kms/kms-encryption.module';
import { PolicyConfigurationRequest } from '#/modules/policies/datasources/entities/policy-configuration-request.entity.db';
import { SafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository';
import { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';

/**
 * Standalone module for {@link ISafePolicyGuardConfigurationRequestsRepository}
 * so that deleting a transaction, through its route or its hook event, can
 * delete the rows of that transaction without importing {@link PoliciesModule}.
 */
@Module({
  imports: [
    PostgresDatabaseModuleV2,
    TypeOrmModule.forFeature([PolicyConfigurationRequest]),
    KmsEncryptionModule,
  ],
  providers: [
    SpaceEncryptionService,
    {
      provide: ISafePolicyGuardConfigurationRequestsRepository,
      useClass: SafePolicyGuardConfigurationRequestsRepository,
    },
  ],
  exports: [ISafePolicyGuardConfigurationRequestsRepository],
})
export class SafePolicyGuardConfigurationRequestsRepositoryModule {}
