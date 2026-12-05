// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { MonthEndReadSources } from '#/modules/month-end-reading/domain/entities/month-end-read.entity';
import { MonthEndReadSession } from '#/modules/month-end-reading/domain/month-end-read-session';
import { RequestPacer } from '#/modules/month-end-reading/domain/request-pacer';
import { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';
import { fetchZerionChainIds } from '#/modules/zerion/domain/zerion-chain-ids.helper';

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
      zerionThrottle: new RequestPacer(this.zerionRequestsPerSecond),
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
}
