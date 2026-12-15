// SPDX-License-Identifier: FSL-1.1-MIT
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

  deleteByKey(key: string): Promise<number>;

  getInvalidationTimeMs(key: string): Promise<number | null>;

  increment(
    cacheKey: string,
    expireTimeSeconds: number | undefined,
    expireDeviatePercent?: number,
  ): Promise<number>;

  /** Takes one off an existing counter, e.g. to give back an unused increment; a missing key stays missing. */
  decrement(cacheKey: string): Promise<void>;

  setCounter(
    key: string,
    value: number,
    expireTimeSeconds: number | undefined,
    expireDeviatePercent?: number,
  ): Promise<void>;
}
