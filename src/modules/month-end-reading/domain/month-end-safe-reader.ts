// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { ConcurrencyLimit } from '#/modules/month-end-reading/domain/concurrency-limit';
import {
  MonthEndReadSources,
  UNTHROTTLED,
} from '#/modules/month-end-reading/domain/entities/month-end-read.entity';
import { MonthEndReadSession } from '#/modules/month-end-reading/domain/month-end-read-session';
import { RequestPacer } from '#/modules/month-end-reading/domain/request-pacer';
import { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';
import {
  fetchZerionChainIds,
  getZerionChainIds,
} from '#/modules/zerion/domain/zerion-chain-ids.helper';

/** Starts the sessions that read the Safes of a Workspace as a month end stores them. */
@Injectable()
export class MonthEndSafeReader {
  private readonly zerionRequestsPerSecond: number;
  private readonly isZerionEnabled: boolean;

  constructor(
    @Inject(MonthEndReadSources)
    private readonly sources: MonthEndReadSources,
    @Inject(IZerionRepository)
    private readonly zerionRepository: IZerionRepository,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
  ) {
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
   *   Safe read from the Transaction Service instead would lack its positions
   */
  public async startCaptureSession(): Promise<MonthEndReadSession> {
    return new MonthEndReadSession(this.sources, {
      zerionChainIds: await this.fetchChainIdsOrThrow(),
      isFresh: true,
      retriesRateLimited: true,
      isMissingZerionChains: false,
      zerionThrottle: new RequestPacer(this.zerionRequestsPerSecond),
      txServiceThrottle: UNTHROTTLED,
    });
  }

  /**
   * A session for one live report: cached Zerion data, at most
   * `maxConcurrentRequests` upstream requests at once, Zerion and the
   * Transaction Service together, and no retry of a 429 response, so a page
   * view cannot drain the upstream quotas. Without the Zerion chain list it
   * reads every Safe from the Transaction Service, as the Assets page does,
   * and says so in {@link MonthEndReadSession.isMissingZerionChains}.
   *
   * @param args.maxConcurrentRequests - At least 1
   */
  public async startLiveSession(args: {
    maxConcurrentRequests: number;
  }): Promise<MonthEndReadSession> {
    const throttle = new ConcurrencyLimit(args.maxConcurrentRequests);
    const chainIds = await this.getChainIdsOrNone();
    return new MonthEndReadSession(this.sources, {
      zerionChainIds: chainIds ?? new Set(),
      isMissingZerionChains: chainIds === null,
      isFresh: false,
      retriesRateLimited: false,
      zerionThrottle: throttle,
      txServiceThrottle: throttle,
    });
  }

  /** No chains when Zerion is off; every Safe is then read from the Transaction Service. */
  private async fetchChainIdsOrThrow(): Promise<Set<string>> {
    if (!this.isZerionEnabled) {
      return new Set();
    }
    const chainIds = await fetchZerionChainIds({
      zerionRepository: this.zerionRepository,
      isTestnet: false,
    });
    if (chainIds.size === 0) {
      throw new Error('Zerion lists no chain with positions');
    }
    return chainIds;
  }

  /**
   * No chains when Zerion is off. Null when Zerion is on and lists no chains
   * or cannot list them; the lookup logs the failure.
   */
  private async getChainIdsOrNone(): Promise<Set<string> | null> {
    if (!this.isZerionEnabled) {
      return new Set();
    }
    const chainIds = await getZerionChainIds({
      zerionRepository: this.zerionRepository,
      loggingService: this.sources.loggingService,
      isTestnet: false,
      source: MonthEndSafeReader.name,
    });
    return chainIds.size === 0 ? null : chainIds;
  }
}
