// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheRouter } from '#/datasources/cache/cache.router';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import { IPortfolioService as DomainPortfolioService } from '#/modules/portfolio/domain/portfolio.service.interface';
import { MAX_SAFE_LOOKUP_CHAINS } from '#/modules/portfolio/schemas/chain-ids.schema';
import type { Portfolio } from '#/modules/portfolio/v1/entities/portfolio.entity';
import { PortfolioRouteMapper } from '#/modules/portfolio/v1/portfolio.mapper';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

/**
 * Portfolio API service.
 * Maps internal domain portfolio to internal API portfolio format.
 */
@Injectable()
export class PortfolioApiService {
  private readonly clearCooldownSeconds: number;
  private readonly recentClearSeconds: number;

  constructor(
    @Inject(DomainPortfolioService)
    private readonly domainPortfolioService: DomainPortfolioService,
    private readonly portfolioRouteMapper: PortfolioRouteMapper,
    @Inject(IChainsRepository)
    private readonly chainsRepository: IChainsRepository,
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    @Inject(CacheService) private readonly cacheService: ICacheService,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
  ) {
    this.clearCooldownSeconds = configurationService.getOrThrow<number>(
      'portfolio.clear.cooldownSeconds',
    );
    this.recentClearSeconds = configurationService.getOrThrow<number>(
      'portfolio.clear.recentClearSeconds',
    );
  }

  /**
   * Returns the portfolio of a Safe. The address must be a Safe on at least
   * one requested chain, checked before Zerion is called, so the paid
   * portfolio cannot be read for an arbitrary address. The Safe check reads
   * only the first {@link MAX_SAFE_LOOKUP_CHAINS} chains and the testnet check
   * reads one cached chain list, so a long list costs no more upstream lookups
   * than a short one.
   *
   * @param args - The Safe, its chains and the portfolio filters
   * @returns The portfolio of the Safe on the requested chains
   * @throws when the address is not a Safe on any of the chains (404)
   */
  public async getPortfolio(args: {
    address: Address;
    fiatCode: string;
    chainIds: Array<string>;
    trusted?: boolean;
    excludeDust?: boolean;
    sync?: boolean;
  }): Promise<Portfolio> {
    await this._assertSafeOnAnyChain({
      address: args.address,
      chainIds: args.chainIds.slice(0, MAX_SAFE_LOOKUP_CHAINS),
    });
    const isTestnet = await this._areTestnetChains(args.chainIds);
    const domainPortfolio = await this.domainPortfolioService.getPortfolio({
      ...args,
      isTestnet,
    });
    return this.portfolioRouteMapper.mapDomainToRoute(domainPortfolio);
  }

  /**
   * Clears the Zerion caches of a Safe. The address must be a Safe on the
   * given chain, and repeat clears within the cooldown are skipped, so the
   * route cannot be used to force paid refetches. A clear is also skipped when
   * the caches were cleared moments ago: a transaction event clears them a few
   * seconds before the client asks, and clearing again would throw away a
   * snapshot that was paid for in between.
   */
  public async clearZerionCaches(args: {
    chainId: string;
    address: Address;
  }): Promise<void> {
    await this.safeRepository.getSafe(args);
    const clears = await this.cacheService.increment(
      CacheRouter.getPortfolioClearCooldownCacheKey({ address: args.address }),
      this.clearCooldownSeconds,
      0,
    );
    if (clears > 1 || (await this._wasClearedRecently(args.address))) {
      return;
    }
    await this.domainPortfolioService.clearZerionCaches({
      address: args.address,
    });
  }

  /**
   * Checks the address is a Safe on at least one chain. Zerion is
   * chain-agnostic and the Safe may be counterfactual on the others, so one
   * deployment is enough. Chains are looked up in order, stopping at the
   * first hit, so a Safe usually costs one cached lookup.
   *
   * @param args.address - The address to check
   * @param args.chainIds - The chains to look for a Safe on
   * @throws when the address is not a Safe on any of the chains (404)
   */
  private async _assertSafeOnAnyChain(args: {
    address: Address;
    chainIds: Array<string>;
  }): Promise<void> {
    for (const chainId of args.chainIds) {
      if (
        await this.safeRepository.isSafe({ chainId, address: args.address })
      ) {
        return;
      }
    }
    throw new HttpExceptionNoLog('Safe not found', HttpStatus.NOT_FOUND);
  }

  /**
   * Whether the Safe's caches were cleared, by an event or a request, within
   * the recent-clear window. Bounded to that window, not the whole settle
   * window, so a second transaction minutes later still gets its clear.
   *
   * @param address - The Safe address
   * @returns True if the last clear is younger than the window
   */
  private async _wasClearedRecently(address: Address): Promise<boolean> {
    const clearedAt = await this.domainPortfolioService.getClearedAt({
      address,
    });
    return (
      clearedAt !== null &&
      Date.now() - clearedAt < this.recentClearSeconds * 1_000
    );
  }

  /**
   * Whether every known chain in the list is a testnet. Reads the cached list
   * of all chains once, so the cost does not grow with the list; unknown
   * chain IDs are ignored, and a list with none known counts as mainnet.
   *
   * @param chainIds - The requested chains, all of them
   * @returns True if all known chains are testnets, false otherwise
   */
  private async _areTestnetChains(chainIds: Array<string>): Promise<boolean> {
    const chains = await this.chainsRepository.getAllChains().catch(() => []);
    const isTestnetById = new Map(
      chains.map((chain) => [chain.chainId, chain.isTestnet]),
    );
    const known = chainIds.filter((chainId) => isTestnetById.has(chainId));
    if (known.length === 0) {
      return false;
    }
    return known.every((chainId) => isTestnetById.get(chainId));
  }
}
