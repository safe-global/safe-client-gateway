// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheRouter } from '#/datasources/cache/cache.router';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import type { BoundedIncrement } from '#/datasources/cache/entities/bounded-increment.entity';
import type { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type {
  AddressRelayLimit,
  AddressRelayUsage,
  SponsoredRelayReservation,
} from '#/modules/relay/domain/entities/address-relay-limit.entity';
import type { SafeCallAuthorization } from '#/modules/relay/domain/entities/safe-call-authorization.entity';
import { SponsoredRelayDenialReason } from '#/modules/relay/domain/entities/sponsored-relay-denial.entity';
import { InvalidTransferError } from '#/modules/relay/domain/errors/invalid-transfer.error';
import { RelayAlreadyInProgressError } from '#/modules/relay/domain/errors/relay-already-in-progress.error';
import { RelayLimitReachedError } from '#/modules/relay/domain/errors/relay-limit-reached.error';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

/**
 * Admits the relays the gateway pays for. An admission reserves the Safe's
 * nonce, one slot of every address limit and one of the chain's shared cap
 * before the relay is sent, and gives them back if it fails, so concurrent
 * requests can never exceed a limit or relay for the same nonce.
 */
@Injectable()
export class SponsoredRelayLimiter {
  private static readonly PERCENT = 100;

  private readonly isEnabled: boolean;
  private readonly chainCap: number;
  private readonly chainCapWindowSeconds: number;
  private readonly chainCapWarningCount: number;
  private readonly inProgressTtlSeconds: number;

  constructor(
    @Inject(CacheService) private readonly cacheService: ICacheService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
    @Inject(ISafeRepository) private readonly safeRepository: ISafeRepository,
  ) {
    this.isEnabled = configurationService.getOrThrow(
      'relay.sponsorship.enabled',
    );
    this.chainCap = configurationService.getOrThrow(
      'relay.sponsorship.chainCap',
    );
    this.chainCapWindowSeconds = configurationService.getOrThrow(
      'relay.sponsorship.chainCapWindowSeconds',
    );
    this.inProgressTtlSeconds = configurationService.getOrThrow(
      'relay.sponsorship.inProgressTtlSeconds',
    );
    const warningPercent = configurationService.getOrThrow<number>(
      'relay.sponsorship.chainCapWarningPercent',
    );
    this.chainCapWarningCount = Math.ceil(
      (this.chainCap * warningPercent) / SponsoredRelayLimiter.PERCENT,
    );
  }

  /**
   * The relays used of a Safe's allowance, or of any other address's for
   * creations. A Safe can own a Safe too: `isCreation` asks for the creations
   * counted against the address, whatever it is.
   */
  async getAddressCount(args: {
    chainId: string;
    address: Address;
    isCreation?: boolean;
  }): Promise<number> {
    const isOnSafe =
      !args.isCreation && (await this.safeRepository.isSafe(args));
    return this.getCount(
      isOnSafe
        ? CacheRouter.getRelayCacheDir(args)
        : CacheRouter.getRelayCreationCacheDir(args),
    );
  }

  /** Whether sponsorship is on and the chain's cap is not yet reached. */
  async isAvailable(chainId: string): Promise<boolean> {
    if (!this.isEnabled) {
      return false;
    }
    const chainCount = await this.getCount(
      CacheRouter.getSponsoredRelaysCacheDir(chainId),
    );
    return chainCount < this.chainCap;
  }

  /**
   * Refuses a relay that is already over a limit, before anything costly is
   * done for it. It reserves nothing: only `relayWithinLimits` admits a relay.
   *
   * @throws InvalidTransferError when no address is limited.
   * @throws RelayLimitReachedError when sponsorship is off, an address is at
   *   its limit or the chain is at its cap.
   */
  async assertWithinLimits(args: {
    chainId: string;
    safe: Address | null;
    limits: ReadonlyArray<AddressRelayLimit>;
  }): Promise<void> {
    const { chainId, safe, limits } = args;
    this.assertSponsored(args);
    const [chainCount, ...addressCounts] = await Promise.all(
      [
        CacheRouter.getSponsoredRelaysCacheDir(chainId),
        ...this.getAddressSlots({ chainId, isOnSafe: safe !== null, limits }),
      ].map((slot) => this.getCount(slot)),
    );
    const usage = limits.map((limit, i) => ({
      ...limit,
      count: addressCounts[i],
    }));
    const exhausted = usage.find(({ count, limit }) => count >= limit);
    if (exhausted) {
      throw this.denyAddress(chainId, exhausted);
    }
    if (chainCount >= this.chainCap) {
      throw this.denyChain(chainId, limits[0].address, chainCount);
    }
  }

  /**
   * Reserves the relay against the Safe's nonce, every address limit and the
   * chain's cap, then runs `relay`. The reservation is given back only when the
   * provider refused the relay; on any other failure the relay may have been
   * sent, so it stays counted.
   *
   * @throws InvalidTransferError when no address is limited.
   * @throws RelayAlreadyInProgressError when the Safe's nonce is already being relayed.
   * @throws RelayLimitReachedError when sponsorship is off, an address is at
   *   its limit or the chain is at its cap.
   */
  async relayWithinLimits<T>(
    args: SponsoredRelayReservation,
    relay: () => Promise<T>,
  ): Promise<T> {
    this.assertSponsored(args);
    const nonceSlots = await this.reserveNonce(args);
    const { addressUsage, addressSlots, chainCount } = await this.reserveLimits(
      args,
    ).catch(async (error: unknown) => {
      await this.releaseNonce(args.chainId, nonceSlots);
      throw error;
    });
    const result = await relay().catch(async (error: unknown) => {
      await this.settleFailedRelay({
        chainId: args.chainId,
        addressUsage,
        nonceSlots,
        addressSlots,
        chainCount,
        error,
      });
      throw error;
    });
    this.logAdmitted({ chainId: args.chainId, addressUsage, chainCount });
    return result;
  }

  private assertSponsored(args: {
    chainId: string;
    limits: ReadonlyArray<AddressRelayLimit>;
  }): void {
    // Fails closed: with no address to count, only the chain cap would apply.
    if (args.limits.length === 0) {
      throw new InvalidTransferError();
    }
    if (!this.isEnabled) {
      this.logDenied({
        chainId: args.chainId,
        reason: SponsoredRelayDenialReason.SponsorshipDisabled,
      });
      throw new RelayLimitReachedError(args.limits[0].address, 0, 0);
    }
  }

  /**
   * A 4xx from the provider means it refused the relay. A timeout, a lost
   * connection, a 5xx or an unreadable response does not prove it was not sent.
   */
  private static isRefusedByProvider(error: unknown): boolean {
    return (
      error instanceof DataSourceError &&
      error.code !== undefined &&
      error.code >= HttpStatus.BAD_REQUEST &&
      error.code < HttpStatus.INTERNAL_SERVER_ERROR
    );
  }

  private async settleFailedRelay(args: {
    chainId: string;
    addressUsage: Array<AddressRelayUsage>;
    nonceSlots: Array<CacheDir>;
    addressSlots: Array<CacheDir>;
    chainCount: number;
    error: unknown;
  }): Promise<void> {
    if (SponsoredRelayLimiter.isRefusedByProvider(args.error)) {
      await Promise.all([
        this.releaseNonce(args.chainId, args.nonceSlots),
        this.release(args.chainId, [
          ...args.addressSlots,
          CacheRouter.getSponsoredRelaysCacheDir(args.chainId),
        ]),
      ]);
      return;
    }
    this.loggingService.warn({
      type: LogType.SponsoredRelayUnconfirmed,
      chainId: args.chainId,
      chainCount: args.chainCount,
      chainCap: this.chainCap,
      addressUsage: args.addressUsage,
      message: asError(args.error).message,
    });
  }

  /** A creation must not spend the allowance of a Safe it names as an owner. */
  private getAddressSlots(args: {
    chainId: string;
    isOnSafe: boolean;
    limits: ReadonlyArray<AddressRelayLimit>;
  }): Array<CacheDir> {
    const { chainId, isOnSafe, limits } = args;
    return limits.map(({ address }) =>
      isOnSafe
        ? CacheRouter.getRelayCacheDir({ chainId, address })
        : CacheRouter.getRelayCreationCacheDir({ chainId, address }),
    );
  }

  private async getCount(cacheDir: CacheDir): Promise<number> {
    const count = await this.cacheService.hGet(cacheDir);
    return count ? Number.parseInt(count, 10) : 0;
  }

  /**
   * Of the calls a Safe authorized for one nonce, only one can execute. The
   * recoveries of a Safe share a slot of their own.
   *
   * @returns the reserved slot, or none for a relay on no existing Safe.
   */
  private async reserveNonce(args: {
    chainId: string;
    authorization: SafeCallAuthorization | null;
  }): Promise<Array<CacheDir>> {
    const { chainId, authorization } = args;
    if (!authorization) {
      return [];
    }
    const slot = CacheRouter.getRelayInProgressCacheDir({
      chainId,
      ...authorization,
    });
    const { incremented } = await this.cacheService.hIncrementIfBelow(
      slot,
      1,
      this.inProgressTtlSeconds,
    );
    if (!incremented) {
      this.logDenied({
        chainId,
        reason: SponsoredRelayDenialReason.AlreadyInProgress,
        address: authorization.safe,
      });
      throw new RelayAlreadyInProgressError(authorization.safe);
    }
    return [slot];
  }

  private async reserveLimits(args: SponsoredRelayReservation): Promise<{
    addressUsage: Array<AddressRelayUsage>;
    addressSlots: Array<CacheDir>;
    chainCount: number;
  }> {
    const addressUsage = await this.reserveAddressSlots(args);
    const addressSlots = this.getAddressSlots({
      chainId: args.chainId,
      isOnSafe: args.authorization !== null,
      limits: addressUsage,
    });
    const chainCount = await this.reserveChainSlot({
      chainId: args.chainId,
      addressUsage,
      addressSlots,
    });
    return { addressUsage, addressSlots, chainCount };
  }

  /** Reserves every address slot or, releasing what it reserved, none. */
  private async reserveAddressSlots(
    args: SponsoredRelayReservation,
  ): Promise<Array<AddressRelayUsage>> {
    const { chainId, limits } = args;
    const isOnSafe = args.authorization !== null;
    const slots = this.getAddressSlots({ chainId, isOnSafe, limits });
    // Settled, so no reservation is still in flight when the others are released.
    const results = await Promise.allSettled(
      args.limits.map(({ limit }, i) =>
        this.cacheService.hIncrementIfBelow(
          slots[i],
          limit,
          args.windowSeconds,
        ),
      ),
    );
    const usage = args.limits.flatMap((limit, i) => {
      const result = results[i];
      return result.status === 'fulfilled' && result.value.incremented
        ? [{ ...limit, count: result.value.count }]
        : [];
    });
    if (usage.length === args.limits.length) {
      return usage;
    }
    await this.release(
      chainId,
      this.getAddressSlots({ chainId, isOnSafe, limits: usage }),
    );
    throw this.toAddressReservationError({ ...args, results });
  }

  private toAddressReservationError(args: {
    chainId: string;
    limits: ReadonlyArray<AddressRelayLimit>;
    results: Array<PromiseSettledResult<BoundedIncrement>>;
  }): Error {
    const rejected = args.results.find(
      (result) => result.status === 'rejected',
    );
    if (rejected) {
      return asError(rejected.reason);
    }
    const index = args.results.findIndex(
      (result) => result.status === 'fulfilled' && !result.value.incremented,
    );
    const { address, limit } = args.limits[index];
    const denied = args.results[index];
    const count = denied.status === 'fulfilled' ? denied.value.count : limit;
    return this.denyAddress(args.chainId, { address, count, limit });
  }

  private denyAddress(
    chainId: string,
    { address, count, limit }: AddressRelayUsage,
  ): RelayLimitReachedError {
    this.logDenied({
      chainId,
      reason: SponsoredRelayDenialReason.AddressLimitReached,
      address,
      addressCount: count,
      addressLimit: limit,
    });
    return new RelayLimitReachedError(address, count, limit);
  }

  private denyChain(
    chainId: string,
    address: Address,
    chainCount: number,
  ): RelayLimitReachedError {
    this.logDenied({
      chainId,
      reason: SponsoredRelayDenialReason.ChainCapReached,
      chainCount,
    });
    return new RelayLimitReachedError(address, chainCount, this.chainCap);
  }

  /** @returns the chain's count, including this relay. */
  private async reserveChainSlot(args: {
    chainId: string;
    addressUsage: Array<AddressRelayUsage>;
    addressSlots: Array<CacheDir>;
  }): Promise<number> {
    const slot = CacheRouter.getSponsoredRelaysCacheDir(args.chainId);
    let chain: BoundedIncrement;
    try {
      chain = await this.cacheService.hIncrementIfBelow(
        slot,
        this.chainCap,
        this.chainCapWindowSeconds,
      );
    } catch (error) {
      await this.release(args.chainId, args.addressSlots);
      throw error;
    }
    if (!chain.incremented) {
      await this.release(args.chainId, args.addressSlots);
      throw this.denyChain(
        args.chainId,
        args.addressUsage[0].address,
        chain.count,
      );
    }
    return chain.count;
  }

  private release(chainId: string, slots: Array<CacheDir>): Promise<void> {
    return this.settleReleases(
      chainId,
      slots.map((slot) => this.cacheService.hDecrementIfPositive(slot)),
    );
  }

  /** Deleted, not decremented: a retry must hold the nonce for the full time. */
  private releaseNonce(chainId: string, slots: Array<CacheDir>): Promise<void> {
    return this.settleReleases(
      chainId,
      slots.map(({ key }) => this.cacheService.deleteByKey(key)),
    );
  }

  private async settleReleases(
    chainId: string,
    releases: Array<Promise<unknown>>,
  ): Promise<void> {
    const results = await Promise.allSettled(releases);
    for (const result of results) {
      if (result.status === 'rejected') {
        this.loggingService.error({
          type: LogType.SponsoredRelayNotReleased,
          chainId,
          message: asError(result.reason).message,
        });
      }
    }
  }

  private logAdmitted(args: {
    chainId: string;
    addressUsage: Array<AddressRelayUsage>;
    chainCount: number;
  }): void {
    const usage = {
      chainId: args.chainId,
      chainCount: args.chainCount,
      chainCap: this.chainCap,
    };
    this.loggingService.info({
      type: LogType.SponsoredRelayAdmitted,
      ...usage,
      addressUsage: args.addressUsage,
    });
    // Exact counts: a relay that fails at a threshold can shift, skip or repeat its event.
    if (args.chainCount === this.chainCap) {
      this.loggingService.error({
        type: LogType.SponsoredRelayCapExhausted,
        ...usage,
      });
    } else if (args.chainCount === this.chainCapWarningCount) {
      this.loggingService.warn({
        type: LogType.SponsoredRelayCapWarning,
        ...usage,
      });
    }
  }

  private logDenied(args: {
    chainId: string;
    reason: SponsoredRelayDenialReason;
    address?: Address;
    addressCount?: number;
    addressLimit?: number;
    chainCount?: number;
  }): void {
    this.loggingService.info({
      type: LogType.SponsoredRelayDenied,
      ...args,
      chainCap: this.chainCap,
    });
  }
}
