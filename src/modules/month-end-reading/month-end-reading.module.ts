// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { BalancesModule } from '#/modules/balances/balances.module';
import { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import { ChainsModule } from '#/modules/chains/chains.module';
import { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import { MonthEndReadSources } from '#/modules/month-end-reading/domain/entities/month-end-read.entity';
import { MonthEndSafeReader } from '#/modules/month-end-reading/domain/month-end-safe-reader';
import { MonthEndWorkspaceSafes } from '#/modules/month-end-reading/domain/month-end-workspace-safes';
import { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';
import { PortfolioModule } from '#/modules/portfolio/portfolio.module';
import { SpacesModule } from '#/modules/spaces/spaces.module';
import { ZerionModule } from '#/modules/zerion/zerion.module';

/**
 * Reads the Safes of a Workspace the way a month end stores them, for the
 * capture and for the live period of the reports; no schedule, no queue.
 */
@Module({
  imports: [
    BalancesModule,
    ChainsModule,
    PortfolioModule,
    SpacesModule,
    ZerionModule,
  ],
  providers: [
    {
      provide: MonthEndReadSources,
      useFactory: (
        chainsRepository: IChainsRepository,
        portfolioRepository: IPortfolioRepository,
        balancesRepository: IBalancesRepository,
        loggingService: ILoggingService,
      ): MonthEndReadSources => ({
        chainsRepository,
        portfolioRepository,
        balancesRepository,
        loggingService,
      }),
      inject: [
        IChainsRepository,
        IPortfolioRepository,
        IBalancesRepository,
        LoggingService,
      ],
    },
    MonthEndSafeReader,
    MonthEndWorkspaceSafes,
  ],
  exports: [MonthEndSafeReader, MonthEndWorkspaceSafes],
})
export class MonthEndReadingModule {}
