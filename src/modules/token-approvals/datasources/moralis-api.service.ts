// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheFirstDataSource } from '#/datasources/cache/cache.first.data.source';
import { CacheRouter } from '#/datasources/cache/cache.router';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { WalletApprovalsPage } from '#/modules/token-approvals/domain/entities/wallet-approval.entity';
import type { Raw } from '#/validation/entities/raw.entity';

const MORALIS_API_KEY_HEADER = 'X-API-Key';

@Injectable()
export class MoralisApi {
  private readonly apiKey: string | undefined;
  private readonly baseUri: string;
  private readonly chains: Record<string, string>;
  private readonly pageSize: number;
  private readonly expireTimeSeconds: number;
  private readonly notFoundExpireTimeSeconds: number;

  constructor(
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(CacheService) private readonly cacheService: ICacheService,
    private readonly dataSource: CacheFirstDataSource,
  ) {
    this.apiKey = this.configurationService.get<string>(
      'tokenApprovals.moralis.apiKey',
    );
    this.baseUri = this.configurationService.getOrThrow<string>(
      'tokenApprovals.moralis.baseUri',
    );
    this.chains = this.configurationService.getOrThrow<Record<string, string>>(
      'tokenApprovals.moralis.chains',
    );
    this.pageSize = this.configurationService.getOrThrow<number>(
      'tokenApprovals.moralis.pageSize',
    );
    this.expireTimeSeconds = this.configurationService.getOrThrow<number>(
      'expirationTimeInSeconds.tokenApprovals',
    );
    this.notFoundExpireTimeSeconds =
      this.configurationService.getOrThrow<number>(
        'expirationTimeInSeconds.notFound.default',
      );
  }

  isSupportedChain(chainId: string): boolean {
    return Object.hasOwn(this.chains, chainId);
  }

  async getWalletApprovals(args: {
    chainId: string;
    safeAddress: Address;
    cursor: string | null;
    timeoutMilliseconds: number;
  }): Promise<Raw<WalletApprovalsPage>> {
    const chain = this.chains[args.chainId];
    if (!chain) {
      throw new DataSourceError(
        `Token approvals are not supported on chain ${args.chainId}`,
        HttpStatus.BAD_REQUEST,
      );
    }
    let page: Raw<WalletApprovalsPage>;
    try {
      const params: Record<string, string | number> = {
        chain,
        limit: this.pageSize,
      };
      if (args.cursor) {
        params.cursor = args.cursor;
      }
      page = await this.dataSource.get<WalletApprovalsPage>({
        cacheDir: CacheRouter.getTokenApprovalsCacheDir({
          chainId: args.chainId,
          safeAddress: args.safeAddress,
          pageSize: this.pageSize,
          cursor: args.cursor,
        }),
        url: `${this.baseUri}/wallets/${args.safeAddress}/approvals`,
        notFoundExpireTimeSeconds: this.notFoundExpireTimeSeconds,
        expireTimeSeconds: this.expireTimeSeconds,
        networkRequest: {
          headers: this.apiKey ? { [MORALIS_API_KEY_HEADER]: this.apiKey } : {},
          params,
          timeout: args.timeoutMilliseconds,
        },
      });
    } catch (error) {
      // Inputs are validated before this call, so any Moralis failure, a 4xx included, is ours.
      const upstream =
        error instanceof NetworkResponseError
          ? `status ${error.response.status}`
          : 'no response';
      throw new DataSourceError(
        `Token approvals provider unavailable (${upstream})`,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    // A body cut off by the timeout reads as null and has already been cached: drop it so the next request refetches.
    if (!page) {
      await this.clearWalletApprovals(args);
      throw new DataSourceError(
        'Token approvals provider unavailable (empty response)',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return page;
  }

  async clearWalletApprovals(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<void> {
    await this.cacheService.deleteByKey(
      CacheRouter.getTokenApprovalsCacheKey(args),
    );
  }
}
