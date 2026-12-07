// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import {
  type Chain,
  createPublicClient,
  custom,
  http,
  type PublicClient,
  RpcRequestError,
} from 'viem';
import { getHttpRpcClient } from 'viem/utils';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheRouter } from '#/datasources/cache/cache.router';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { ChainApiManager } from '#/datasources/common/chain-api.manager';
import type { IBlockchainApiManager } from '#/domain/interfaces/blockchain-api.manager.interface';
import { IConfigApi } from '#/domain/interfaces/config-api.interface';
import type { Chain as DomainChain } from '#/modules/chains/domain/entities/chain.entity';
import { RpcUriAuthentication } from '#/modules/chains/domain/entities/rpc-uri-authentication.entity';
import { ChainSchema } from '#/modules/chains/domain/entities/schemas/chain.schema';

@Injectable()
export class BlockchainApiManager
  extends ChainApiManager<PublicClient>
  implements IBlockchainApiManager
{
  private static readonly INFURA_URL_PATTERN = 'infura';
  private readonly infuraApiKey: string;
  private readonly rpcExpirationTimeInSeconds: number;

  constructor(
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(IConfigApi) private readonly configApi: IConfigApi,
    @Inject(CacheService) private readonly cacheService: ICacheService,
  ) {
    super();
    this.infuraApiKey = this.configurationService.getOrThrow<string>(
      'blockchain.infura.apiKey',
    );
    this.rpcExpirationTimeInSeconds =
      this.configurationService.getOrThrow<number>(
        'expirationTimeInSeconds.rpc',
      );
  }

  getApi(chainId: string): Promise<PublicClient> {
    return this.getOrCreateApi(chainId);
  }

  async getUncachedApi(args: {
    chainId: string;
    rpcUri?: string;
    timeoutMilliseconds?: number;
    retryCount?: number;
  }): Promise<PublicClient> {
    const chain = await this.getDomainChain(args.chainId);

    return createPublicClient({
      chain: this.formatChain(chain),
      // Without a URL, viem uses the chain's configured RPC.
      transport: http(args.rpcUri, {
        timeout: args.timeoutMilliseconds,
        retryCount: args.retryCount,
      }),
    });
  }

  protected async createApi(chainId: string): Promise<PublicClient> {
    return this._createCachedRpcClient(await this.getDomainChain(chainId));
  }

  private getDomainChain(chainId: string): Promise<DomainChain> {
    return this.configApi.getChain(chainId).then(ChainSchema.parse);
  }

  override destroyApi(chainId: string): void {
    if (!this.hasApi(chainId)) {
      return;
    }

    super.destroyApi(chainId);

    const key = CacheRouter.getRpcRequestsKey(chainId);
    this.cacheService.deleteByKey(key).catch(() => {
      // Cache deletion is best-effort; failures are non-critical
    });
  }

  /**
   * Creates a {@link PublicClient} with a cache layer for RPC requests
   * @param domainChain {@link DomainChain} to create the client for
   */
  _createCachedRpcClient(domainChain: DomainChain): PublicClient {
    const chain = this.formatChain(domainChain);

    const rpcUrl = chain.rpcUrls.default.http[0];
    const rpcClient = getHttpRpcClient(rpcUrl);

    const request = async (body: {
      method: string;
      params?: unknown;
    }): Promise<unknown> => {
      const cacheDir = CacheRouter.getRpcRequestsCacheDir({
        chainId: domainChain.chainId,
        method: body.method,
        params: ((): string => {
          try {
            // We cannot be certain of the shape of the params object
            return JSON.stringify(body.params);
          } catch {
            return '';
          }
        })(),
      });

      const cache = await this.cacheService.hGet(cacheDir);

      if (cache != null) {
        return JSON.parse(cache);
      }

      const { error, result } = await rpcClient.request({
        body,
      });

      if (error) {
        throw new RpcRequestError({
          body,
          error,
          url: rpcUrl,
        });
      }

      await this.cacheService.hSet(
        cacheDir,
        JSON.stringify(result),
        this.rpcExpirationTimeInSeconds,
      );

      return result;
    };

    return createPublicClient({
      chain,
      transport: custom({
        request,
      }),
    });
  }

  private formatChain(chain: DomainChain): Chain {
    return {
      id: Number(chain.chainId),
      name: chain.chainName,
      nativeCurrency: chain.nativeCurrency,
      rpcUrls: {
        default: {
          http: [this.formatRpcUri(chain.rpcUri)],
        },
      },
    };
  }

  /**
   * Formats rpcUri to include the Infura API key if the rpcUri is an Infura URL
   * and the authentication method is {@link RpcUriAuthentication.ApiKeyPath}.
   * @param rpcUri rpcUri to format
   * @returns Formatted rpcUri
   */
  private formatRpcUri(rpcUri: DomainChain['rpcUri']): string {
    return rpcUri.authentication === RpcUriAuthentication.ApiKeyPath &&
      rpcUri.value.includes(BlockchainApiManager.INFURA_URL_PATTERN)
      ? rpcUri.value + this.infuraApiKey
      : rpcUri.value;
  }
}
