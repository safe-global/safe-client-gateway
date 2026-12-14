// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { MockedObject } from 'vitest';
import { redisClientFactory } from '#/__tests__/redis-client.factory';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import type { RedisClientType } from '#/datasources/cache/cache.module';
import { CacheRouter } from '#/datasources/cache/cache.router';
import { RedisCacheService } from '#/datasources/cache/redis.cache.service';
import type { ILoggingService } from '#/logging/logging.interface';
import { SiweApi } from '#/modules/siwe/datasources/siwe-api.service';

const mockLoggingService: MockedObject<ILoggingService> = {
  info: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
};

describe('SiweApi with Redis', () => {
  let target: SiweApi;
  let redisClient: RedisClientType;
  let nonceTtlSeconds: number;

  beforeAll(async () => {
    // Not 0, and not the database other Redis specs flush
    redisClient = await redisClientFactory({ database: 14 });
  });

  afterAll(async () => {
    await redisClient.quit();
  });

  beforeEach(() => {
    nonceTtlSeconds = faker.number.int({ min: 60, max: 3_600 });
    const fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set('auth.nonceTtlSeconds', nonceTtlSeconds);
    fakeConfigurationService.set(
      'expirationTimeInSeconds.default',
      faker.number.int({ min: 60, max: 3_600 }),
    );
    fakeConfigurationService.set('expirationTimeInSeconds.deviatePercent', 0);
    target = new SiweApi(
      fakeConfigurationService,
      new RedisCacheService(
        redisClient,
        mockLoggingService,
        fakeConfigurationService,
        '',
      ),
    );
  });

  function nonceKey(nonce: string): string {
    return CacheRouter.getAuthNonceCacheDir(nonce).key;
  }

  it('should store the nonce with the configured TTL', async () => {
    const nonce = faker.string.alphanumeric({ length: 17 });

    await target.storeNonce(nonce);

    const ttl = await redisClient.ttl(nonceKey(nonce));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(nonceTtlSeconds);
  });

  it('should consume a stored nonce only once', async () => {
    const nonce = faker.string.alphanumeric({ length: 17 });
    await target.storeNonce(nonce);

    await expect(target.consumeNonce(nonce)).resolves.toBe(true);
    await expect(target.consumeNonce(nonce)).resolves.toBe(false);
    await expect(redisClient.exists(nonceKey(nonce))).resolves.toBe(0);
  });

  it('should not consume an expired nonce', async () => {
    const nonce = faker.string.alphanumeric({ length: 17 });
    await target.storeNonce(nonce);
    await redisClient.pExpire(nonceKey(nonce), 1);
    await new Promise((resolve) => setTimeout(resolve, 10));

    await expect(target.consumeNonce(nonce)).resolves.toBe(false);
  });

  it('should let only one of concurrent consumers consume a nonce', async () => {
    const nonce = faker.string.alphanumeric({ length: 17 });
    await target.storeNonce(nonce);

    const results = await Promise.all(
      Array.from({ length: faker.number.int({ min: 2, max: 10 }) }, () =>
        target.consumeNonce(nonce),
      ),
    );

    expect(results.filter(Boolean)).toHaveLength(1);
  });
});
