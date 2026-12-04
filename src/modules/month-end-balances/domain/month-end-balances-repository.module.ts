// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgresDatabaseModuleV2 } from '#/datasources/db/v2/postgres-database.module';
import { KmsEncryptionModule } from '#/datasources/kms/kms-encryption.module';
import { SpaceMonthEndBalance } from '#/modules/month-end-balances/datasources/entities/space-month-end-balance.entity.db';
import { MonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository';
import { IMonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository.interface';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';

/**
 * The stored month ends, shared by the capture and the Reports routes so
 * that each can be loaded behind its own flag.
 */
@Module({
  imports: [
    PostgresDatabaseModuleV2,
    TypeOrmModule.forFeature([SpaceMonthEndBalance]),
    KmsEncryptionModule,
  ],
  providers: [
    SpaceEncryptionService,
    {
      provide: IMonthEndBalancesRepository,
      useClass: MonthEndBalancesRepository,
    },
  ],
  exports: [IMonthEndBalancesRepository],
})
export class MonthEndBalancesRepositoryModule {}
