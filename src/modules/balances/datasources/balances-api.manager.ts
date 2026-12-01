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
import {
  type INetworkService,
  NetworkService,
} from '#/datasources/network/network.service.interface';
import type { IBalancesApi } from '#/domain/interfaces/balances-api.interface';
import type { IBalancesApiManager } from '#/domain/interfaces/balances-api.manager.interface';
import { IConfigApi } from '#/domain/interfaces/config-api.interface';
import { IPricesApi } from '#/modules/balances/datasources/prices-api.interface';
import { SafeBalancesApi } from '#/modules/balances/datasources/safe-balances-api.service';
import { ChainSchema } from '#/modules/chains/domain/entities/schemas/chain.schema';
import { getTransactionServiceUrl } from '#/modules/chains/domain/helpers/transaction-service-url.helper';
import { type Raw, rawify } from '#/validation/entities/raw.entity';

@Injectable()
export class BalancesApiManager
  extends ChainApiManager<SafeBalancesApi>
  implements IBalancesApiManager
{
  private readonly useVpcUrl: boolean;
  private readonly fiatCodes: Array<string>;

  constructor(
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(IConfigApi) private readonly configApi: IConfigApi,
    private readonly dataSource: CacheFirstDataSource,
    @Inject(CacheService) private readonly cacheService: ICacheService,
    private readonly httpErrorFactory: HttpErrorFactory,
    @Inject(IPricesApi) private readonly coingeckoApi: IPricesApi,
    @Inject(NetworkService) private readonly networkService: INetworkService,
  ) {
    super();
    this.useVpcUrl = this.configurationService.getOrThrow<boolean>(
      'safeTransaction.useVpcUrl',
    );
    this.fiatCodes = this.configurationService.getOrThrow<Array<string>>(
      'balances.providers.zerion.currencies',
    );
  }

  getApi(chainId: string): Promise<IBalancesApi> {
    return this.getOrCreateApi(chainId);
  }

  /**
   * Returns `balances.providers.zerion.currencies`, not CoinGecko's wider
   * `simple/supported_vs_currencies`.
   */
  getFiatCodes(): Promise<Raw<Array<string>>> {
    return Promise.resolve(rawify([...this.fiatCodes]));
  }

  protected async createApi(chainId: string): Promise<SafeBalancesApi> {
    const chain = await this.configApi
      .getChain(chainId)
      .then(ChainSchema.parse);

    return new SafeBalancesApi(
      chainId,
      getTransactionServiceUrl(chain, this.useVpcUrl),
      this.dataSource,
      this.cacheService,
      this.configurationService,
      this.httpErrorFactory,
      this.coingeckoApi,
      this.networkService,
    );
  }
}
