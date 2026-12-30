// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import type { Address, Hex } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { IRelayApi } from '#/domain/interfaces/relay-api.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { BalancesService } from '#/modules/balances/routes/balances.service';
import type {
  NoFeeCampaignConfiguration,
  RelayRules,
} from '#/modules/relay/domain/entities/relay.configuration';
import type { Relay } from '#/modules/relay/domain/entities/relay.entity';
import type { RelayEligibility } from '#/modules/relay/domain/entities/relay-eligibility.entity';
import { ExceedsMaxGasLimitError } from '#/modules/relay/domain/errors/exceeds-max-gas-limit';
import type { IRelayer } from '#/modules/relay/domain/interfaces/relayer.interface';
import { LimitAddressesMapper } from '#/modules/relay/domain/limit-addresses.mapper';
import { SafeCallVerifier } from '#/modules/relay/domain/safe-call-verifier.service';
import { SponsoredRelayLimiter } from '#/modules/relay/domain/sponsored-relay-limiter.service';
import type { Raw } from '#/validation/entities/raw.entity';

@Injectable()
export class NoFeeCampaignRelayer implements IRelayer {
  private readonly relayConfiguration: NoFeeCampaignConfiguration;
  private static readonly DEFAULT_FIAT_CODE = 'USD';

  constructor(
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
    private readonly limitAddressesMapper: LimitAddressesMapper,
    @Inject(IRelayApi) private readonly relayApi: IRelayApi,
    @Inject(BalancesService) private readonly balancesService: BalancesService,
    private readonly sponsoredRelayLimiter: SponsoredRelayLimiter,
    private readonly safeCallVerifier: SafeCallVerifier,
  ) {
    this.relayConfiguration = configurationService.getOrThrow(
      'relay.noFeeCampaign',
    );
  }

  async canRelay(args: {
    chainId: string;
    address: Address;
    isCreation?: boolean;
  }): Promise<RelayEligibility> {
    const [limit, currentCount, isAvailable] = await Promise.all([
      this.getAddressLimit(args),
      this.getRelayCount(args),
      this.sponsoredRelayLimiter.isAvailable(args.chainId),
    ]);
    return {
      result: isAvailable && currentCount < limit,
      currentCount,
      limit,
    };
  }

  async relay(args: {
    version: string;
    chainId: string;
    to: Address;
    data: Hex;
    gasLimit: bigint | null;
    safeTxHash?: Hex;
  }): Promise<Raw<Relay>> {
    const { safe, addresses } =
      await this.limitAddressesMapper.resolveTarget(args);

    const maxGasLimit = BigInt(
      this.relayConfiguration[Number.parseInt(args.chainId, 10)].maxGasLimit,
    );

    // A declared limit can only refuse: the call must also fit when estimated.
    if (args.gasLimit !== null && args.gasLimit > maxGasLimit) {
      throw new ExceedsMaxGasLimitError(args.gasLimit, maxGasLimit);
    }

    const limits = await Promise.all(
      addresses.map(async (address) => ({
        address,
        limit: await this.getAddressLimit({ chainId: args.chainId, address }),
      })),
    );
    await this.sponsoredRelayLimiter.assertWithinLimits({
      chainId: args.chainId,
      safe,
      limits,
    });

    // No Safe exists yet for a Safe creation or a signer deployment.
    const authorization =
      safe === null
        ? null
        : await this.safeCallVerifier.verify({ ...args, safe });
    // Not concurrent: only an authorized call is worth an estimate.
    await this.safeCallVerifier.assertWithinGasLimit({ ...args, maxGasLimit });

    return this.sponsoredRelayLimiter.relayWithinLimits(
      {
        chainId: args.chainId,
        authorization,
        limits,
        windowSeconds: this.getSecondsUntilEnd(args.chainId),
      },
      () =>
        this.relayApi.relay({
          chainId: args.chainId,
          to: args.to,
          data: args.data,
          safeTxHash: args.safeTxHash,
        }),
    );
  }

  async getRelaysRemaining(args: {
    chainId: string;
    address: Address;
    isCreation?: boolean;
  }): Promise<{ remaining: number; limit: number }> {
    const { result, currentCount, limit } = await this.canRelay(args);
    return { remaining: result ? limit - currentCount : 0, limit };
  }

  /** The address's limit for the campaign, 0 outside it. */
  private async getAddressLimit(args: {
    chainId: string;
    address: Address;
  }): Promise<number> {
    const chainConfiguration =
      this.relayConfiguration[Number.parseInt(args.chainId, 10)];
    if (!(chainConfiguration && this.isActive(args.chainId))) {
      return 0;
    }
    const currentSafeTokenBalance = await this.getTokenBalance(args);
    return this.getLimit(
      currentSafeTokenBalance,
      chainConfiguration.relayRules,
    );
  }

  private getRelayCount(args: {
    chainId: string;
    address: Address;
    isCreation?: boolean;
  }): Promise<number> {
    if (!this.isActive(args.chainId)) {
      return Promise.resolve(0);
    }
    return this.sponsoredRelayLimiter.getAddressCount(args);
  }

  /** Counts last until the campaign ends. */
  private getSecondsUntilEnd(chainId: string): number {
    return Math.floor(
      this.relayConfiguration[Number.parseInt(chainId, 10)].endsAtTimeStamp -
        Date.now() / 1000,
    );
  }

  private getLimit(tokenBalance: bigint, relayRules: RelayRules): number {
    // Sort rules by balanceMin ascending to ensure proper range checking
    const sortedRules = relayRules.sort((a, b) => {
      if (a.balanceMin < b.balanceMin) {
        return -1;
      }
      if (a.balanceMin > b.balanceMin) {
        return 1;
      }
      return 0;
    });

    for (const rule of sortedRules) {
      if (rule.balanceMin <= tokenBalance && tokenBalance <= rule.balanceMax) {
        return rule.limit;
      }
    }

    // Return 0 if no rules matched
    return 0;
  }

  private async getTokenBalance(args: {
    chainId: string;
    address: Address;
  }): Promise<bigint> {
    const chainConfiguration =
      this.relayConfiguration[Number.parseInt(args.chainId, 10)];

    if (!chainConfiguration) {
      return BigInt(0);
    }

    try {
      const balance = await this.balancesService.getTokenBalance({
        chainId: args.chainId,
        safeAddress: args.address,
        fiatCode: NoFeeCampaignRelayer.DEFAULT_FIAT_CODE,
        tokenAddress: chainConfiguration.safeTokenAddress,
      });

      if (!balance) {
        return BigInt(0);
      }

      return BigInt(balance.balance);
    } catch (error) {
      // If we fail to get token balance, return 0 (safest fallback)
      this.loggingService.warn(`Failed to get token balance: ${error}`);
      return BigInt(0);
    }
  }

  private isActive(chainId: string): boolean {
    const chainConfiguration =
      this.relayConfiguration[Number.parseInt(chainId, 10)];
    const unixTimestampNow: number = Date.now() / 1000;

    // Return false of configuration for no-fee campaign is absent
    if (!chainConfiguration?.safeTokenAddress) {
      return false;
    }

    const hasStarted = unixTimestampNow >= chainConfiguration.startsAtTimeStamp;
    const hasNotEnded = unixTimestampNow <= chainConfiguration.endsAtTimeStamp;

    return hasStarted && hasNotEnded;
  }
}
