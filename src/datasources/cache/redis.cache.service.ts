// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import chunk from 'lodash/chunk';
import { ClientOfflineError, type ErrorReply, MultiErrorReply } from 'redis';
import { IConfigurationService } from '#/config/configuration.service.interface';
import type { RedisClientType } from '#/datasources/cache/cache.module';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import { CacheKeyPrefix, MAX_TTL } from '#/datasources/cache/constants';
import type { BoundedIncrement } from '#/datasources/cache/entities/bounded-increment.entity';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import type { Deletion } from '#/datasources/cache/entities/deletion.entity';
import { DECREMENT_IF_POSITIVE_SCRIPT } from '#/datasources/cache/scripts/decrement-if-positive.script';
import {
  DELETE_AND_MARK_SCRIPT,
  DeleteAndMarkReplySchema,
} from '#/datasources/cache/scripts/delete-and-mark.script';
import {
  INCREMENT_IF_BELOW_SCRIPT,
  IncrementIfBelowReplySchema,
} from '#/datasources/cache/scripts/increment-if-below.script';
import { runScript } from '#/datasources/cache/scripts/run-script';
import { SET_CACHE_IF_FRESH_SCRIPT } from '#/datasources/cache/scripts/set-cache-if-fresh.script';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { deviateRandomlyByPercentage } from '#/domain/common/utils/number';
import type { ICacheReadiness } from '#/domain/interfaces/cache-readiness.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';

@Injectable()
export class RedisCacheService
  implements ICacheService, ICacheReadiness, OnApplicationShutdown
{
  /** Bounds how long one script holds up the other clients of Redis. */
  private static readonly MAX_DELETIONS_PER_SCRIPT = 100;

  private readonly quitTimeoutInSeconds: number = 2;
  private readonly defaultExpirationTimeInSeconds: number;
  private readonly defaultExpirationDeviatePercent: number;
  private pendingDeletions: Array<Deletion> = [];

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
    const invalidationKey = this.getMarkerKey(cacheDir.key);
    const expirationTime = this.getHashExpirationTime(
      expireTimeSeconds,
      this.defaultExpirationDeviatePercent,
    );
    try {
      const result = await runScript(this.client, SET_CACHE_IF_FRESH_SCRIPT, {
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
        await runScript(this.client, INCREMENT_IF_BELOW_SCRIPT, {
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
      await runScript(this.client, DECREMENT_IF_POSITIVE_SCRIPT, {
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

  /**
   * One event clears many keys at once, so the deletions requested in the same
   * turn of the event loop share one script call.
   */
  async deleteByKey(key: string, refuseForMs = 0): Promise<number> {
    const { promise, resolve, reject } = Promise.withResolvers<number>();
    if (this.pendingDeletions.length === 0) {
      setImmediate(() => {
        this.flushDeletions().catch((error) => {
          this.loggingService.error({
            type: LogType.CacheError,
            source: 'RedisCacheService',
            event: `Error flushing deletions: ${asError(error).message}`,
          });
        });
      });
    }
    this.pendingDeletions.push({
      key,
      invalidationTimeMs: Date.now() + refuseForMs,
      refuseForMs,
      resolve,
      reject,
    });
    try {
      return await promise;
    } catch (error) {
      // Logged here, as the batch runs in the request context of its first key.
      this.loggingService.error({
        type: LogType.CacheError,
        source: 'RedisCacheService',
        event: `Error deleting ${this._prefixKey(key)} or setting/expiring ${this.getMarkerKey(key)}`,
      });
      throw error;
    }
  }

  private async flushDeletions(): Promise<void> {
    const deletions = this.pendingDeletions;
    this.pendingDeletions = [];
    await Promise.all(
      chunk(deletions, RedisCacheService.MAX_DELETIONS_PER_SCRIPT).map(
        (batch) => this.deleteBatch(batch),
      ),
    );
  }

  /** Settles each deletion of the batch; never rejects itself. */
  private async deleteBatch(batch: Array<Deletion>): Promise<void> {
    const outcomes = await this.deleteAndMark(batch).catch((error) =>
      batch.map(() => asError(error)),
    );
    batch.forEach((deletion, index) => {
      const outcome = outcomes[index];
      if (typeof outcome === 'number') {
        deletion.resolve(outcome);
      } else {
        deletion.reject(outcome);
      }
    });
  }

  private async deleteAndMark(
    batch: Array<Deletion>,
  ): Promise<Array<number | ErrorReply>> {
    // The markers of a batch share the lifetime that the longest one needs
    const refuseForMs = Math.max(...batch.map((one) => one.refuseForMs));
    const markerTtl = this.enforceMaxRedisTTL(
      this.defaultExpirationTimeInSeconds + Math.ceil(refuseForMs / 1_000),
    );
    return DeleteAndMarkReplySchema.parse(
      await runScript(this.client, DELETE_AND_MARK_SCRIPT, {
        keys: batch.flatMap(({ key }) => [
          this._prefixKey(key),
          this.getMarkerKey(key),
        ]),
        arguments: [
          markerTtl.toString(),
          ...batch.map(({ invalidationTimeMs }) =>
            invalidationTimeMs.toString(),
          ),
        ],
      }),
    );
  }

  private getMarkerKey(key: string): string {
    return this._prefixKey(
      RedisCacheService.invalidationTimeMsCacheDir(key).key,
    );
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
   * reconnecting when `disableOfflineQueue` is set, but queues MULTI
   * regardless. Applies the same fail-fast to those batches.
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
   * Closes the connection to Redis once the HTTP server has closed, as a request
   * can still change data and has to clear its cache. This tries to gracefully
   * close the connection. If the Redis instance is not responding it invokes
   * {@link forceQuit}.
   */
  async onApplicationShutdown(): Promise<void> {
    this.loggingService.warn({
      type: LogType.CacheEvent,
      source: 'RedisCacheService',
      event: 'Closing Redis connection',
    });
    if (!this.client.isReady) {
      // `quit` would wait for a connection, and give up a pending one unclosed
      this.client.destroy();
      return;
    }
    const forceQuitTimeout = setTimeout(() => {
      this.forceQuit();
    }, this.quitTimeoutInSeconds * 1000);
    try {
      await this.flushDeletions();
      await this.client.quit();
    } catch {
      // `quit` rejects if the connection has already closed, also by `forceQuit`.
      // `destroy` does nothing then.
      this.client.destroy();
    } finally {
      clearTimeout(forceQuitTimeout);
    }
  }

  /**
   * Forces the closing of the Redis connection associated with this service.
   */
  private forceQuit(): void {
    this.loggingService.warn({
      type: LogType.CacheEvent,
      source: 'RedisCacheService',
      event: 'Forcing Redis connection close',
    });
    // Not guarded by `isOpen`, which is false as soon as `quit` was called. An
    // uncaught throw in this `setTimeout` callback would crash the process.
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
