// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { ILoggingService, LoggingService } from '#/logging/logging.interface';
import { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import type { MonthEndFetchSources } from '#/modules/month-end-balances/domain/fetching/entities/month-end-fetch.entity';
import { MonthEndFetchSession } from '#/modules/month-end-balances/domain/fetching/month-end-fetch-session';
import { RequestPacer } from '#/modules/month-end-balances/domain/fetching/request-pacer';
import { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';
import { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';

/** Starts the sessions that fetch the Safes of a Workspace as a month end stores them. */
@Injectable()
export class MonthEndSafeFetcher {
  private readonly sources: MonthEndFetchSources;
  private readonly zerionRequestsPerSecond: number;
  private readonly isZerionEnabled: boolean;

  constructor(
    @Inject(IChainsRepository) chainsRepository: IChainsRepository,
    @Inject(IPortfolioRepository) portfolioRepository: IPortfolioRepository,
    @Inject(IBalancesRepository) balancesRepository: IBalancesRepository,
    @Inject(LoggingService) loggingService: ILoggingService,
    @Inject(IZerionRepository)
    private readonly zerionRepository: IZerionRepository,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
  ) {
    this.sources = {
      chainsRepository,
      portfolioRepository,
      balancesRepository,
      loggingService,
    };
    this.zerionRequestsPerSecond = configurationService.getOrThrow<number>(
      'monthEndCapture.zerionRequestsPerSecond',
    );
    this.isZerionEnabled =
      configurationService.getOrThrow<boolean>('features.zerion');
  }

  /**
   * A session for one capture run: fresh Zerion data at the capture rate,
   * with one retry of a 429 response.
   *
   * @throws when Zerion is on and lists no chains, or cannot list them: a
   *   Safe fetched from the Transaction Service instead would lack its
   *   positions
   */
  public async startCaptureSession(): Promise<MonthEndFetchSession> {
    return new MonthEndFetchSession(this.sources, {
      zerionChainIds: await this.fetchChainIdsOrThrow(),
      isFresh: true,
      retriesRateLimited: true,
      zerionThrottle: new RequestPacer(this.zerionRequestsPerSecond),
    });
  }

  /** No chains when Zerion is off; every Safe is then fetched from the Transaction Service. */
  private async fetchChainIdsOrThrow(): Promise<Set<string>> {
    if (!this.isZerionEnabled) {
      return new Set();
    }
    const mapping =
      await this.zerionRepository.getChainIdToNetworkMapping(false);
    const chainIds = new Set(Object.keys(mapping));
    if (chainIds.size === 0) {
      throw new Error('Zerion lists no chain with positions');
    }
    return chainIds;
  }
}
