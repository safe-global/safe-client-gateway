// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgresDatabaseModuleV2 } from '#/datasources/db/v2/postgres-database.module';
import { KmsEncryptionModule } from '#/datasources/kms/kms-encryption.module';
import { BalancesModule } from '#/modules/balances/balances.module';
import { ChainsModule } from '#/modules/chains/chains.module';
import { SpaceMonthEndBalance } from '#/modules/month-end-balances/datasources/entities/space-month-end-balance.entity.db';
import { MonthEndSafeFetcher } from '#/modules/month-end-balances/domain/fetching/month-end-safe-fetcher';
import { MonthEndWorkspaceSafes } from '#/modules/month-end-balances/domain/fetching/month-end-workspace-safes';
import { MonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository';
import { IMonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository.interface';
import { PortfolioModule } from '#/modules/portfolio/portfolio.module';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';
import { SpacesModule } from '#/modules/spaces/spaces.module';
import { ZerionModule } from '#/modules/zerion/zerion.module';

/**
 * The stored month ends and the fetch of the Safes of a Workspace as a month
 * end stores them, for the capture and the Reports routes; no queue.
 */
@Module({
  imports: [
    PostgresDatabaseModuleV2,
    TypeOrmModule.forFeature([SpaceMonthEndBalance]),
    KmsEncryptionModule,
    BalancesModule,
    ChainsModule,
    PortfolioModule,
    SpacesModule,
    ZerionModule,
  ],
  providers: [
    SpaceEncryptionService,
    {
      provide: IMonthEndBalancesRepository,
      useClass: MonthEndBalancesRepository,
    },
    MonthEndSafeFetcher,
    MonthEndWorkspaceSafes,
  ],
  exports: [
    IMonthEndBalancesRepository,
    MonthEndSafeFetcher,
    MonthEndWorkspaceSafes,
  ],
})
export class MonthEndBalancesModule {}
