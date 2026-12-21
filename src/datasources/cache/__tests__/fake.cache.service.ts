// SPDX-License-Identifier: FSL-1.1-MIT
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import type { BoundedIncrement } from '#/datasources/cache/entities/bounded-increment.entity';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import type { ICacheReadiness } from '#/domain/interfaces/cache-readiness.interface';

export class FakeCacheService implements ICacheService, ICacheReadiness {
  private cache: Record<string, Record<string, string> | number> = {};
  private isReady = true;

  ping(): Promise<unknown> {
    return this.isReady ? Promise.resolve() : Promise.reject();
  }

  setReadyState(isReady: boolean): void {
    this.isReady = isReady;
  }

  keyCount(): number {
    return Object.keys(this.cache).length;
  }

  clear(): void {
    this.cache = {};
  }

  async deleteByKey(key: string): Promise<number> {
    const deletedCount = Object.hasOwn(this.cache, key) ? 1 : 0;
    delete this.cache[key];
    await this.hSet(
      FakeCacheService.invalidationTimeMsCacheDir(key),
      Date.now().toString(),
      1, // non-falsy expireTimeSeconds, otherwise it wouldn't be written
    );
    return deletedCount;
  }

  async getInvalidationTimeMs(key: string): Promise<number | null> {
    const value = await this.hGet(
      FakeCacheService.invalidationTimeMsCacheDir(key),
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

  getCounter(key: string): Promise<number | null> {
    const value = this.cache[key];
    return Number.isInteger(value) && typeof value === 'number'
      ? Promise.resolve(value)
      : Promise.resolve(null);
  }

  hGet(cacheDir: CacheDir): Promise<string | null> {
    const record = this.cache[cacheDir.key] as
      | Record<string, string>
      | undefined;

    return Promise.resolve(record?.[cacheDir.field] ?? null);
  }

  hSet(
    cacheDir: CacheDir,
    value: string | number,
    expireTimeSeconds: number | undefined,
  ): Promise<void> {
    if (!expireTimeSeconds || expireTimeSeconds <= 0) {
      return Promise.resolve();
    }
    if (typeof value === 'number') {
      this.cache[cacheDir.key] = value;
      return Promise.resolve();
    }
    const fields = this.cache[cacheDir.key];
    if (fields === undefined) {
      this.cache[cacheDir.key] = {};
    }
    (this.cache[cacheDir.key] as Record<string, string>)[cacheDir.field] =
      value;
    return Promise.resolve();
  }

  async hSetIfFresh(
    cacheDir: CacheDir,
    value: string,
    expireTimeSeconds: number,
    requestStartTimeMs: number,
  ): Promise<boolean> {
    const markerDir = FakeCacheService.invalidationTimeMsCacheDir(cacheDir.key);
    const marker = (
      this.cache[markerDir.key] as Record<string, string> | undefined
    )?.[markerDir.field];
    const invalidationTime = Number(marker);
    if (
      expireTimeSeconds <= 0 ||
      (marker &&
        (!Number.isInteger(invalidationTime) ||
          invalidationTime >= requestStartTimeMs))
    ) {
      return false;
    }
    await this.hSet(cacheDir, value, expireTimeSeconds);
    return true;
  }

  // Synchronous between read and write, so as atomic as the Redis script.
  hIncrementIfBelow(
    cacheDir: CacheDir,
    limit: number,
    _expireTimeSeconds: number,
  ): Promise<BoundedIncrement> {
    const count = Number(this.readField(cacheDir) ?? 0);
    if (count >= limit) {
      return Promise.resolve({ incremented: false, count });
    }
    this.writeField(cacheDir, (count + 1).toString());
    return Promise.resolve({ incremented: true, count: count + 1 });
  }

  hDecrementIfPositive(cacheDir: CacheDir): Promise<void> {
    const count = Number(this.readField(cacheDir) ?? 0);
    if (count > 0) {
      this.writeField(cacheDir, (count - 1).toString());
    }
    return Promise.resolve();
  }

  private readField(cacheDir: CacheDir): string | undefined {
    const record = this.cache[cacheDir.key] as
      | Record<string, string>
      | undefined;
    return record?.[cacheDir.field];
  }

  private writeField(cacheDir: CacheDir, value: string): void {
    const record = (this.cache[cacheDir.key] ?? {}) as Record<string, string>;
    record[cacheDir.field] = value;
    this.cache[cacheDir.key] = record;
  }

  increment(
    cacheKey: string,
    _expireTimeSeconds: number | undefined,
  ): Promise<number> {
    let currentValue: number = this.cache[cacheKey] as number;
    currentValue = currentValue ? currentValue + 1 : 1;
    this.cache[cacheKey] = currentValue;
    return Promise.resolve(currentValue);
  }

  decrement(cacheKey: string): Promise<void> {
    const currentValue = this.cache[cacheKey];
    if (typeof currentValue === 'number') {
      this.cache[cacheKey] = currentValue - 1;
    }
    return Promise.resolve();
  }

  setCounter(
    key: string,
    value: number,
    _expireTimeSeconds: number | undefined,
  ): Promise<void> {
    this.cache[key] = value;
    return Promise.resolve();
  }
}
