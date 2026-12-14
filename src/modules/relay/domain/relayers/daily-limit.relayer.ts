// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import type { Address, Hex } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { IRelayApi } from '#/domain/interfaces/relay-api.interface';
import type { Relay } from '#/modules/relay/domain/entities/relay.entity';
import type { RelayEligibility } from '#/modules/relay/domain/entities/relay-eligibility.entity';
import type { IRelayer } from '#/modules/relay/domain/interfaces/relayer.interface';
import { LimitAddressesMapper } from '#/modules/relay/domain/limit-addresses.mapper';
import { SponsoredRelayLimiter } from '#/modules/relay/domain/sponsored-relay-limiter';
import type { Raw } from '#/validation/entities/raw.entity';

@Injectable()
export class DailyLimitRelayer implements IRelayer {
  private readonly limit: number;
  private readonly ttlSeconds: number;

  constructor(
    @Inject(IConfigurationService) configurationService: IConfigurationService,
    private readonly limitAddressesMapper: LimitAddressesMapper,
    @Inject(IRelayApi) private readonly relayApi: IRelayApi,
    private readonly sponsoredRelayLimiter: SponsoredRelayLimiter,
  ) {
    this.limit = configurationService.getOrThrow('relay.limit');
    this.ttlSeconds = configurationService.getOrThrow('relay.ttlSeconds');
  }

  async canRelay(args: {
    chainId: string;
    address: Address;
  }): Promise<RelayEligibility> {
    const currentCount = await this.getRelayCount(args);
    return {
      result: currentCount < this.limit,
      currentCount,
      limit: this.limit,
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
    const relayAddresses =
      await this.limitAddressesMapper.getLimitAddresses(args);

    return this.sponsoredRelayLimiter.relayWithinLimits(
      {
        chainId: args.chainId,
        limits: relayAddresses.map((address) => ({
          address,
          limit: this.limit,
        })),
        windowSeconds: this.ttlSeconds,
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
  }): Promise<{ remaining: number; limit: number }> {
    const [currentCount, isAvailable] = await Promise.all([
      this.getRelayCount(args),
      this.sponsoredRelayLimiter.isAvailable(args.chainId),
    ]);
    return {
      remaining: isAvailable ? Math.max(this.limit - currentCount, 0) : 0,
      limit: this.limit,
    };
  }

  private getRelayCount(args: {
    chainId: string;
    address: Address;
  }): Promise<number> {
    return this.sponsoredRelayLimiter.getAddressCount(args);
  }
}
