// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ClientOfflineError, MultiErrorReply } from 'redis';
import { IConfigurationService } from '#/config/configuration.service.interface';
import type { RedisClientType } from '#/datasources/cache/cache.module';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import { CacheKeyPrefix, MAX_TTL } from '#/datasources/cache/constants';
import type { BoundedIncrement } from '#/datasources/cache/entities/bounded-increment.entity';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import { DECREMENT_IF_EXISTS_SCRIPT } from '#/datasources/cache/scripts/decrement-if-exists.script';
import { DECREMENT_IF_POSITIVE_SCRIPT } from '#/datasources/cache/scripts/decrement-if-positive.script';
import {
  INCREMENT_IF_BELOW_SCRIPT,
  IncrementIfBelowReplySchema,
} from '#/datasources/cache/scripts/increment-if-below.script';
import { SET_CACHE_IF_FRESH_SCRIPT } from '#/datasources/cache/scripts/set-cache-if-fresh.script';
import { SET_INVALIDATION_TIME_SCRIPT } from '#/datasources/cache/scripts/set-invalidation-time.script';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { deviateRandomlyByPercentage } from '#/domain/common/utils/number';
import type { ICacheReadiness } from '#/domain/interfaces/cache-readiness.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';

@Injectable()
export class RedisCacheService
  implements ICacheService, ICacheReadiness, OnModuleDestroy
{
  private readonly quitTimeoutInSeconds: number = 2;
  private readonly defaultExpirationTimeInSeconds: number;
  private readonly defaultExpirationDeviatePercent: number;

  constructor(
    @Inject('RedisClient') private readonly client: RedisClientType,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(CacheKeyPrefix) private readonly keyPrefix: string,
  ) {
    this.defaultExpirationTimeInSeconds =
      this.configurationService.getOrThrow<number>(
        'expirationTimeInSeconds.default',
      );
    this.defaultExpirationDeviatePercent =
      this.configurationService.getOrThrow<number>(
        'expirationTimeInSeconds.deviatePercent',
      );
  }

  ping(): Promise<unknown> {
    return this.client.ping();
  }

  ready(): boolean {
    return this.client.isReady;
  }

  async getCounter(key: string): Promise<number | null> {
    const value = await this.client.get(this._prefixKey(key));
    const numericValue = Number(value);
    return Number.isInteger(numericValue) ? numericValue : null;
  }

  async hSet(
    cacheDir: CacheDir,
    value: string,
    expireTimeSeconds: number | undefined,
    expireDeviatePercent?: number,
  ): Promise<void> {
    if (!expireTimeSeconds || expireTimeSeconds <= 0) {
      return;
    }

    const key = this._prefixKey(cacheDir.key);
    const expirationTime = this.getHashExpirationTime(
      expireTimeSeconds,
      expireDeviatePercent ?? this.defaultExpirationDeviatePercent,
    );

    try {
      this.failFastWhenOffline();
      // One MULTI/EXEC: a single round trip, and the value is never stored
      // without its TTL.
      // NX - Set expiry only when the key has no expiry
      // See https://redis.io/commands/expire/
      await this.client
        .multi()
        .hSet(key, cacheDir.field, value)
        .expire(key, expirationTime, 'NX')
        .exec();
    } catch (error) {
      this.loggingService.error({
        type: LogType.CacheError,
        source: 'RedisCacheService',
        event: `Error setting/expiring ${key}:${cacheDir.field}`,
      });
      await this.client.unlink(key);
      // EXEC wraps a failed command in MultiErrorReply; rethrow the Redis
      // error itself, as the separate commands did.
      throw error instanceof MultiErrorReply
        ? (error.errors().next().value ?? error)
        : error;
    }
  }

  async hSetIfFresh(
    cacheDir: CacheDir,
    value: string,
    expireTimeSeconds: number,
    requestStartTimeMs: number,
  ): Promise<boolean> {
    if (expireTimeSeconds <= 0) {
      return false;
    }

    const key = this._prefixKey(cacheDir.key);
    const invalidationKey = this._prefixKey(
      RedisCacheService.invalidationTimeMsCacheDir(cacheDir.key).key,
    );
    const expirationTime = this.getHashExpirationTime(
      expireTimeSeconds,
      this.defaultExpirationDeviatePercent,
    );
    try {
      const result = await this.client.eval(SET_CACHE_IF_FRESH_SCRIPT, {
        keys: [key, invalidationKey],
        arguments: [
          cacheDir.field,
          value,
          expirationTime.toString(),
          requestStartTimeMs.toString(),
        ],
      });
      return result === 1;
    } catch (error) {
      this.loggingService.error({
        type: LogType.CacheError,
        source: 'RedisCacheService',
        event: `Error conditionally setting/expiring ${key}:${cacheDir.field}`,
      });
      throw error;
    }
  }

  async hGet(cacheDir: CacheDir): Promise<string | null> {
    const key = this._prefixKey(cacheDir.key);
    return await this.client.hGet(key, cacheDir.field);
  }

  async hIncrementIfBelow(
    cacheDir: CacheDir,
    limit: number,
    expireTimeSeconds: number,
  ): Promise<BoundedIncrement> {
    const key = this._prefixKey(cacheDir.key);
    // EXPIRE rejects 0 and a negative TTL would delete the counter at once.
    const expirationTime = this.enforceMaxRedisTTL(
      Math.max(expireTimeSeconds, 1),
    );
    try {
      this.failFastWhenOffline();
      const [incremented, count] = IncrementIfBelowReplySchema.parse(
        await this.client.eval(INCREMENT_IF_BELOW_SCRIPT, {
          keys: [key],
          arguments: [
            cacheDir.field,
            limit.toString(),
            expirationTime.toString(),
          ],
        }),
      );
      return { incremented: incremented === 1, count };
    } catch (error) {
      this.loggingService.error({
        type: LogType.CacheError,
        source: 'RedisCacheService',
        event: `Error incrementing ${key}:${cacheDir.field}`,
      });
      throw error;
    }
  }

  async hDecrementIfPositive(cacheDir: CacheDir): Promise<void> {
    const key = this._prefixKey(cacheDir.key);
    try {
      this.failFastWhenOffline();
      await this.client.eval(DECREMENT_IF_POSITIVE_SCRIPT, {
        keys: [key],
        arguments: [cacheDir.field],
      });
    } catch (error) {
      this.loggingService.error({
        type: LogType.CacheError,
        source: 'RedisCacheService',
        event: `Error decrementing ${key}:${cacheDir.field}`,
      });
      throw error;
    }
  }

  async deleteByKey(key: string): Promise<number> {
    const keyWithPrefix = this._prefixKey(key);
    const invalidationKey = this._prefixKey(
      RedisCacheService.invalidationTimeMsCacheDir(key).key,
    );
    // One pipelined round trip. A pipeline rather than MULTI, so the UNLINK
    // still runs if Redis refuses the marker write (e.g. maxmemory reached).
    // see https://redis.io/commands/unlink/
    const pipeline = this.client.multi().unlink(keyWithPrefix);
    if (this.defaultExpirationTimeInSeconds > 0) {
      const ttl = this.enforceMaxRedisTTL(this.defaultExpirationTimeInSeconds);
      pipeline.eval(SET_INVALIDATION_TIME_SCRIPT, {
        keys: [invalidationKey],
        arguments: [Date.now().toString(), ttl.toString()],
      });
    }

    try {
      this.failFastWhenOffline();
      const [unlinkedCount] = await pipeline.execAsPipeline();
      return Number(unlinkedCount);
    } catch (error) {
      this.loggingService.error({
        type: LogType.CacheError,
        source: 'RedisCacheService',
        event: `Error deleting ${keyWithPrefix} or setting/expiring ${invalidationKey}`,
      });
      // A failed pipeline can complete after another invalidation has set its marker.
      throw error;
    }
  }

  async getInvalidationTimeMs(key: string): Promise<number | null> {
    const value = await this.hGet(
      RedisCacheService.invalidationTimeMsCacheDir(key),
    );

    if (!value) {
      return null;
    }

    const invalidationTimeMs = Number(value);
    return Number.isInteger(invalidationTimeMs) ? invalidationTimeMs : null;
  }

  private static invalidationTimeMsCacheDir(key: string): CacheDir {
    return new CacheDir(`invalidationTimeMs:${key}`, '');
  }

  async increment(
    cacheKey: string,
    expireTimeSeconds: number | undefined,
    expireDeviatePercent?: number,
  ): Promise<number> {
    const key = this._prefixKey(cacheKey);
    const transaction = this.client.multi().incr(key);
    if (expireTimeSeconds !== undefined && expireTimeSeconds > 0) {
      const expirationTime = this.enforceMaxRedisTTL(
        deviateRandomlyByPercentage(
          expireTimeSeconds,
          expireDeviatePercent ?? this.defaultExpirationDeviatePercent,
        ),
      );

      transaction.expire(key, expirationTime, 'NX');
    }
    const [incrRes] = await transaction.get(key).exec();
    return Number(incrRes);
  }

  async decrement(cacheKey: string): Promise<void> {
    await this.client.eval(DECREMENT_IF_EXISTS_SCRIPT, {
      keys: [this._prefixKey(cacheKey)],
    });
  }

  async setCounter(
    key: string,
    value: number,
    expireTimeSeconds: number,
    expireDeviatePercent?: number,
  ): Promise<void> {
    const expirationTime = this.enforceMaxRedisTTL(
      deviateRandomlyByPercentage(
        expireTimeSeconds,
        expireDeviatePercent ?? this.defaultExpirationDeviatePercent,
      ),
    );

    await this.client.set(this._prefixKey(key), value, {
      EX: expirationTime,
    });
  }

  /**
   * node-redis rejects single commands with {@link ClientOfflineError} while
   * reconnecting when `disableOfflineQueue` is set, but queues MULTI and
   * pipelines regardless. Applies the same fail-fast to those batches.
   */
  private failFastWhenOffline(): void {
    if (this.client.options.disableOfflineQueue && !this.client.isReady) {
      throw new ClientOfflineError();
    }
  }

  /**
   * Constructs a prefixed key string.
   *
   * This function takes a key string as an input and prefixes it with `this.keyPrefix`.
   * If `this.keyPrefix` is empty, it returns the original key without any prefix.
   *
   * @param key - The original key string that needs to be prefixed.
   * @returns A string that combines `this.keyPrefix` and the original `key` with a hyphen.
   *          If `this.keyPrefix` is empty, the original `key` is returned without any modification.
   * @private
   */
  private _prefixKey(key: string): string {
    if (this.keyPrefix.length === 0) {
      return key;
    }

    return `${this.keyPrefix}-${key}`;
  }

  /**
   * Closes the connection to Redis when the module associated with this service
   * is destroyed. This tries to gracefully close the connection. If the Redis
   * instance is not responding it invokes {@link forceQuit}.
   */
  async onModuleDestroy(): Promise<void> {
    this.loggingService.warn({
      type: LogType.CacheEvent,
      source: 'RedisCacheService',
      event: 'Closing Redis connection',
    });
    const forceQuitTimeout = setTimeout(() => {
      this.forceQuit();
    }, this.quitTimeoutInSeconds * 1000);
    try {
      await this.client.quit();
    } catch {
      // `quit` throws `ClientClosedError` if the connection is already closed
      // (e.g. the socket dropped). Fall back to a force close.
      this.forceQuit();
    } finally {
      clearTimeout(forceQuitTimeout);
    }
  }

  /**
   * Forces the closing of the Redis connection associated with this service.
   */
  private forceQuit(): void {
    // `destroy` throws `ClientClosedError` when the socket is no longer open.
    // As this runs in a `setTimeout` callback, an uncaught throw here would
    // crash the process, so guard against it.
    if (!this.client.isOpen) {
      return;
    }
    this.loggingService.warn({
      type: LogType.CacheEvent,
      source: 'RedisCacheService',
      event: 'Forcing Redis connection close',
    });
    try {
      this.client.destroy();
    } catch {
      this.loggingService.error({
        type: LogType.CacheError,
        source: 'RedisCacheService',
        event: 'Error forcing Redis connection close',
      });
    }
  }

  private getHashExpirationTime(ttl: number, deviationPercent: number): number {
    return this.enforceMaxRedisTTL(
      deviateRandomlyByPercentage(ttl, deviationPercent),
    );
  }

  /**
   * Enforces the maximum TTL for Redis to prevent overflow errors.
   *
   * @param {number} ttl - The TTL to enforce.
   *
   * @returns {number} The integer TTL, capped at MAX_TTL. Floored because Redis
   * EX/EXPIRE require integer seconds and reject a fractional value.
   */
  private enforceMaxRedisTTL(ttl: number): number {
    return Math.floor(Math.min(ttl, MAX_TTL));
  }
}
