// SPDX-License-Identifier: FSL-1.1-MIT
import type { BoundedIncrement } from '#/datasources/cache/entities/bounded-increment.entity';
import type { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';

export const CacheService = Symbol('ICacheService');

export interface ICacheService {
  getCounter(key: string): Promise<number | null>;

  hSet(
    cacheDir: CacheDir,
    value: string,
    expireTimeSeconds: number | undefined,
    expireDeviatePercent?: number,
  ): Promise<void>;

  hSetIfFresh(
    cacheDir: CacheDir,
    value: string,
    expireTimeSeconds: number,
    requestStartTimeMs: number,
  ): Promise<boolean>;

  hGet(cacheDir: CacheDir): Promise<string | null>;

  /**
   * Atomically increments the counter at `cacheDir` unless it is already at
   * `limit`. The expiry is set only when the hash has none, so the window is
   * fixed from the first increment rather than extended by later ones.
   */
  hIncrementIfBelow(
    cacheDir: CacheDir,
    limit: number,
    expireTimeSeconds: number,
  ): Promise<BoundedIncrement>;

  /**
   * Atomically decrements the counter at `cacheDir` when it is above zero,
   * keeping its expiry. A missing counter is left missing.
   */
  hDecrementIfPositive(cacheDir: CacheDir): Promise<void>;

  /**
   * Deletes `key`, and makes {@link hSetIfFresh} refuse values that were
   * requested until now.
   *
   * @param refuseForMs - how much longer to refuse them. Pass it before a slow
   * change, whose previous state could otherwise be cached until it is done.
   */
  deleteByKey(key: string, refuseForMs?: number): Promise<number>;

  getInvalidationTimeMs(key: string): Promise<number | null>;

  increment(
    cacheKey: string,
    expireTimeSeconds: number | undefined,
    expireDeviatePercent?: number,
  ): Promise<number>;

  setCounter(
    key: string,
    value: number,
    expireTimeSeconds: number | undefined,
    expireDeviatePercent?: number,
  ): Promise<void>;
}
