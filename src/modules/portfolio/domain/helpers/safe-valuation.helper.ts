// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { ZodError } from 'zod';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { LogType } from '#/domain/common/entities/log-type.entity';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import type { Balance } from '#/modules/balances/domain/entities/balance.entity';
import { getTxServiceTrusted } from '#/modules/balances/domain/trusted-token-list.helper';
import { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import type { PortfolioSnapshot } from '#/modules/portfolio/domain/entities/portfolio-snapshot.entity';
import { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';
import type { Caip10Address } from '#/validation/entities/schemas/caip-10-addresses.schema';

/** Where a Safe's value comes from: the shared portfolio snapshot, or the Transaction Service. */
export type SafeValuation =
  | { source: 'zerion'; snapshot: PortfolioSnapshot }
  | { source: 'tx_service'; balances: Array<Balance> };

/** A requested Safe whose chain resolved and whose address is a Safe on it. */
export type ResolvedSafe = {
  chain: Chain;
  address: Address;
  safe: Safe;
  /**
   * Its snapshot on a Zerion chain; its Transaction Service balances on any
   * other chain, or when the snapshot is missing.
   *
   * @throws when the Transaction Service fails, so the Safe is dropped rather than shown as 0
   */
  getValuation: () => Promise<SafeValuation>;
};

type ValuationArgs = {
  currency: string;
  trusted: boolean;
  /** The calling service, logged as `source`. */
  source: string;
};

/**
 * Resolves requested Safes and values them from the portfolio snapshot GET
 * /v1/portfolio caches, one Zerion /positions call per wallet and environment,
 * and from the Transaction Service where Zerion cannot.
 */
@Injectable()
export class SafeValuationHelper {
  private readonly zerionEnabled: boolean;
  private readonly zerionTestnetsEnabled: boolean;

  constructor(
    @Inject(IChainsRepository)
    private readonly chainsRepository: IChainsRepository,
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    @Inject(IZerionRepository)
    private readonly zerionRepository: IZerionRepository,
    @Inject(IPortfolioRepository)
    private readonly portfolioRepository: IPortfolioRepository,
    @Inject(IBalancesRepository)
    private readonly balancesRepository: IBalancesRepository,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {
    this.zerionEnabled =
      configurationService.getOrThrow<boolean>('features.zerion');
    this.zerionTestnetsEnabled = configurationService.getOrThrow<boolean>(
      'features.zerionTestnets',
    );
  }

  /**
   * Resolves each Safe's chain and Safe, then reads the snapshot of every
   * wallet on a Zerion chain. A Safe that cannot be resolved is logged and
   * left out, and no snapshot is read for it.
   *
   * @param args.safes - The requested Safes, already limited by the caller
   * @returns The resolved Safes, in request order
   */
  async resolveSafes(
    args: ValuationArgs & { safes: ReadonlyArray<Caip10Address> },
  ): Promise<Array<ResolvedSafe>> {
    const chainsById = await this.resolveChains(args.safes);
    // Validate every Safe before any Zerion call, so a non-Safe address never
    // spends a paid call.
    const safes = await this.getSafes({ ...args, chainsById });
    const zerionChainIds = await this.getZerionChainIds({
      chains: safes.map(({ chain }) => chain),
      source: args.source,
    });
    const isOnZerion = (chain: Chain): boolean =>
      zerionChainIds.get(chain.isTestnet)?.has(chain.chainId) ?? false;
    const snapshots = await this.fetchSnapshotsOncePerWallet({
      ...args,
      safes: safes.filter(({ chain }) => isOnZerion(chain)),
    });

    return safes.map((safe) => ({
      ...safe,
      getValuation: (): Promise<SafeValuation> => {
        if (!isOnZerion(safe.chain)) {
          return this.getTxServiceValuation({ ...args, ...safe });
        }
        const snapshot = snapshots.get(this.getWalletKey(safe));
        return snapshot
          ? Promise.resolve<SafeValuation>({ source: 'zerion', snapshot })
          : this.getDegradedValuation({ ...args, ...safe });
      },
    }));
  }

  private async resolveChains(
    safes: ReadonlyArray<Caip10Address>,
  ): Promise<Map<string, Chain>> {
    const chainIds = [...new Set(safes.map(({ chainId }) => chainId))];
    const settled = await Promise.allSettled(
      chainIds.map((chainId) => this.chainsRepository.getChain(chainId)),
    );
    const chains = new Map<string, Chain>();
    settled.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        chains.set(chainIds[i], result.value);
      } else {
        this.loggingService.warn(
          `Error while getting chain ${chainIds[i]}: ${asError(result.reason)}`,
        );
      }
    });
    return chains;
  }

  private async getSafes(args: {
    safes: ReadonlyArray<Caip10Address>;
    chainsById: Map<string, Chain>;
    source: string;
  }): Promise<Array<Omit<ResolvedSafe, 'getValuation'>>> {
    const settled = await Promise.allSettled(
      args.safes.map(async ({ chainId, address }) => {
        const chain = args.chainsById.get(chainId);
        if (!chain) {
          throw new Error(`Chain ${chainId} could not be resolved`);
        }
        const safe = await this.safeRepository.getSafe({ chainId, address });
        return { chain, address, safe };
      }),
    );
    const resolved: Array<Omit<ResolvedSafe, 'getValuation'>> = [];
    settled.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        resolved.push(result.value);
      } else {
        // Debug: addresses come from the client, so anyone could flood the logs.
        this.loggingService.debug({
          type: LogType.PortfolioRequestError,
          source: args.source,
          event: 'Safe could not be resolved',
          safeAddress: args.safes[i].address,
          chainId: args.safes[i].chainId,
          detail: asError(result.reason).message,
        });
      }
    });
    return resolved;
  }

  /** A failed lookup leaves that environment empty, so its Safes fall back to the Transaction Service. */
  private async getZerionChainIds(args: {
    chains: Array<Chain>;
    source: string;
  }): Promise<Map<boolean, Set<string>>> {
    const chainIds = new Map<boolean, Set<string>>();
    if (!this.zerionEnabled) {
      return chainIds;
    }
    const environments = new Set(
      args.chains
        .filter((chain) => this.zerionTestnetsEnabled || !chain.isTestnet)
        .map((chain) => chain.isTestnet),
    );
    await Promise.all(
      [...environments].map(async (isTestnet) => {
        try {
          const mapping =
            await this.zerionRepository.getChainIdToNetworkMapping(isTestnet);
          chainIds.set(isTestnet, new Set(Object.keys(mapping)));
        } catch (error) {
          this.loggingService.warn({
            type: LogType.ZerionChainListError,
            source: args.source,
            event: 'Zerion chain lookup failed',
            isTestnet,
            detail: asError(error).message,
          });
        }
      }),
    );
    return chainIds;
  }

  /** One snapshot covers every chain of an address, so it is fetched once per (address, environment). */
  private async fetchSnapshotsOncePerWallet(
    args: ValuationArgs & { safes: Array<Omit<ResolvedSafe, 'getValuation'>> },
  ): Promise<Map<string, PortfolioSnapshot>> {
    const wallets = new Map<string, { address: Address; isTestnet: boolean }>();
    for (const safe of args.safes) {
      wallets.set(this.getWalletKey(safe), {
        address: safe.address,
        isTestnet: safe.chain.isTestnet,
      });
    }

    const snapshots = new Map<string, PortfolioSnapshot>();
    await Promise.all(
      [...wallets.entries()].map(async ([key, { address, isTestnet }]) => {
        try {
          snapshots.set(
            key,
            await this.portfolioRepository.getPortfolioSnapshot({
              address,
              fiatCode: args.currency,
              trusted: args.trusted,
              isTestnet,
            }),
          );
        } catch (error) {
          this.logSnapshotError({ address, error, source: args.source });
        }
      }),
    );
    return snapshots;
  }

  private getWalletKey(safe: { address: Address; chain: Chain }): string {
    return `${safe.address}_${safe.chain.isTestnet}`;
  }

  /** Schema drift is an error (a contract break to investigate); anything else is a warning. */
  private logSnapshotError(args: {
    address: Address;
    error: unknown;
    source: string;
  }): void {
    const { address, error, source } = args;
    if (error instanceof ZodError) {
      this.loggingService.error({
        type: LogType.PortfolioRequestError,
        source,
        event: 'Portfolio schema drift',
        safeAddress: address,
        detail: error.message,
      });
    } else {
      this.loggingService.warn({
        type: LogType.PortfolioRequestError,
        source,
        event: 'Portfolio request failed',
        safeAddress: address,
        detail: asError(error).message,
      });
    }
  }

  /** The Transaction Service for a Safe on a Zerion chain whose snapshot is missing. */
  private async getDegradedValuation(
    args: ValuationArgs & { chain: Chain; address: Address },
  ): Promise<SafeValuation> {
    const valuation = await this.getTxServiceValuation(args);
    this.loggingService.warn({
      type: LogType.PortfolioDegradedServe,
      source: args.source,
      safeAddress: args.address,
      chainId: args.chain.chainId,
      balanceSource: 'balances_repo',
    });
    return valuation;
  }

  private async getTxServiceValuation(
    args: ValuationArgs & { chain: Chain; address: Address },
  ): Promise<SafeValuation> {
    try {
      const balances = await this.balancesRepository.getBalances({
        chain: args.chain,
        safeAddress: args.address,
        fiatCode: args.currency,
        trusted: getTxServiceTrusted(args),
      });
      return { source: 'tx_service', balances };
    } catch (error) {
      this.loggingService.warn({
        type: LogType.PortfolioDegradedServe,
        source: args.source,
        safeAddress: args.address,
        chainId: args.chain.chainId,
        balanceSource: 'unavailable',
        detail: asError(error).message,
      });
      throw error;
    }
  }
}
