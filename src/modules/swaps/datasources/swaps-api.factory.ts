// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheFirstDataSource } from '#/datasources/cache/cache.first.data.source';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { ChainApiManager } from '#/datasources/common/chain-api.manager';
import { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import type { ISwapsApiFactory } from '#/domain/interfaces/swaps-api.factory';
import type { ISwapsApi } from '#/domain/interfaces/swaps-api.interface';
import { CowSwapApi } from '#/modules/swaps/datasources/cowswap-api.service';

@Injectable()
export class SwapsApiFactory
  extends ChainApiManager<ISwapsApi>
  implements ISwapsApiFactory
{
  private readonly apiKey: string;
  private readonly expireTimeSeconds: number;
  private readonly notFoundExpireTimeSeconds: number;
  private readonly settledAfterSeconds: number;

  constructor(
    private readonly dataSource: CacheFirstDataSource,
    @Inject(CacheService) private readonly cacheService: ICacheService,
    private readonly httpErrorFactory: HttpErrorFactory,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
  ) {
    super();
    this.apiKey = this.configurationService.getOrThrow<string>('swaps.apiKey');
    this.expireTimeSeconds = this.configurationService.getOrThrow<number>(
      'expirationTimeInSeconds.swaps',
    );
    this.notFoundExpireTimeSeconds =
      this.configurationService.getOrThrow<number>(
        'expirationTimeInSeconds.notFound.swaps',
      );
    this.settledAfterSeconds = this.configurationService.getOrThrow<number>(
      'swaps.orderSettledAfterSeconds',
    );
  }

  getApi(chainId: string): Promise<ISwapsApi> {
    return this.getOrCreateApi(chainId);
  }

  protected createApi(chainId: string): ISwapsApi {
    const baseUrl = this.configurationService.getOrThrow<string>(
      `swaps.api.${chainId}`,
    );

    return new CowSwapApi({
      chainId,
      baseUrl,
      apiKey: this.apiKey,
      dataSource: this.dataSource,
      cacheService: this.cacheService,
      httpErrorFactory: this.httpErrorFactory,
      expireTimeSeconds: this.expireTimeSeconds,
      notFoundExpireTimeSeconds: this.notFoundExpireTimeSeconds,
      settledAfterSeconds: this.settledAfterSeconds,
    });
  }
}
