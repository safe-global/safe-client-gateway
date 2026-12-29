// SPDX-License-Identifier: FSL-1.1-MIT

import { once } from 'node:events';
import { type AddressInfo, connect, createServer } from 'node:net';
import { faker } from '@faker-js/faker';
import chunk from 'lodash/chunk';
import { ClientOfflineError, createClient } from 'redis';
import type { MockedObject } from 'vitest';
import { fakeJson } from '#/__tests__/faker';
import { redisClientFactory } from '#/__tests__/redis-client.factory';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/configuration';
import type { RedisClientType } from '#/datasources/cache/cache.module';
import { MAX_TTL } from '#/datasources/cache/constants';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import { RedisCacheService } from '#/datasources/cache/redis.cache.service';
import { offsetByPercentage } from '#/domain/common/utils/number';
import type { ILoggingService } from '#/logging/logging.interface';

const mockLoggingService: MockedObject<ILoggingService> = {
  info: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
};

const configurationService = {
  getOrThrow: vi.fn(),
} as MockedObject<IConfigurationService>;
const mockConfigurationService = vi.mocked(configurationService);

describe('RedisCacheService', () => {
  let redisCacheService: RedisCacheService;
  let defaultExpirationTimeInSeconds: number;
  let defaultExpirationDeviatePercent: number;
  let maxTtlDeviated: number;
  const keyPrefix = '';
  let redisClient: RedisClientType;

  // Not 0: `flushDb` would wipe other specs' keys.
  const redisDatabase = 15;

  beforeAll(async () => {
    redisClient = await redisClientFactory({ database: redisDatabase });
  });

  afterAll(async () => {
    await redisClient.quit();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    await redisClient.flushDb();
    defaultExpirationTimeInSeconds = faker.number.int({ min: 60, max: 3600 });
    defaultExpirationDeviatePercent = faker.number.int({ min: 1, max: 99 });
    maxTtlDeviated =
      MAX_TTL - (MAX_TTL * defaultExpirationDeviatePercent) / 100;
    mockConfigurationService.getOrThrow.mockImplementation((key) => {
      if (key === 'expirationTimeInSeconds.default') {
        return defaultExpirationTimeInSeconds;
      }
      if (key === 'expirationTimeInSeconds.deviatePercent') {
        return defaultExpirationDeviatePercent;
      }
      throw Error(`Unexpected key: ${key}`);
    });

    redisCacheService = new RedisCacheService(
      redisClient,
      mockLoggingService,
      mockConfigurationService,
      keyPrefix,
    );
  });

  it('Setting key without setting expireTimeSeconds does not store the value', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    const value = fakeJson();

    await redisCacheService.hSet(cacheDir, value, undefined);

    const storedValue = await redisClient.hGet(cacheDir.key, cacheDir.field);
    expect(storedValue).toBeNull();
  });

  it('Setting key with expireTimeSeconds does store the value with the provided TTL', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    const value = fakeJson();
    const expireTime = faker.number.int();

    await redisCacheService.hSet(cacheDir, value, expireTime, 0);

    const storedValue = await redisClient.hGet(cacheDir.key, cacheDir.field);
    const ttl = await redisClient.ttl(cacheDir.key);
    expect(storedValue).toEqual(value);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(expireTime);
  });

  it('Setting key with expireTimeSeconds and expireDeviatePercent does store the value with the deviated TTL', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    const value = fakeJson();
    const expireTime = faker.number.int({ min: 1, max: 3600 });
    const expireDeviatePercent = faker.number.int({ min: 1, max: 100 });
    const maxDeviation = offsetByPercentage(expireTime, expireDeviatePercent);

    await redisCacheService.hSet(
      cacheDir,
      value,
      expireTime,
      expireDeviatePercent,
    );

    const storedValue = await redisClient.hGet(cacheDir.key, cacheDir.field);
    const ttl = await redisClient.ttl(cacheDir.key);
    expect(storedValue).toEqual(value);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(maxDeviation);
  });

  it('Setting key with expireTimeSeconds and no expireDeviatePercent does store the value with the default TTL deviation', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    const value = fakeJson();
    const expireTime = faker.number.int({ min: 1, max: 3600 });
    const maxDeviation = offsetByPercentage(
      expireTime,
      defaultExpirationDeviatePercent,
    );
    await redisCacheService.hSet(cacheDir, value, expireTime);

    const storedValue = await redisClient.hGet(cacheDir.key, cacheDir.field);
    const ttl = await redisClient.ttl(cacheDir.key);
    expect(storedValue).toEqual(value);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(maxDeviation);
  });

  it('Getting key gets the stored value', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    const value = fakeJson();
    await redisClient.hSet(cacheDir.key, cacheDir.field, value);

    const storedValue = await redisCacheService.hGet(cacheDir);

    expect(storedValue).toEqual(value);
  });

  it('Deleting key deletes the stored value and sets invalidationTime', async () => {
    const startTime = Date.now();
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    const value = fakeJson();
    await redisClient.hSet(cacheDir.key, cacheDir.field, value);

    await redisCacheService.deleteByKey(cacheDir.key);

    const storedValue = await redisClient.hGet(cacheDir.key, cacheDir.field);
    const invalidationTime = Number(
      await redisClient.hGet(`invalidationTimeMs:${cacheDir.key}`, ''),
    );
    const invalidationTimeTtl = await redisClient.ttl(
      `invalidationTimeMs:${cacheDir.key}`,
    );
    expect(storedValue).toBeNull();
    expect(invalidationTime).toBeGreaterThanOrEqual(startTime);
    expect(invalidationTimeTtl).toBeGreaterThan(0);
    expect(invalidationTimeTtl).toBeLessThanOrEqual(
      defaultExpirationTimeInSeconds,
    );
  });

  it('Deleting key returns the number of removed keys', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    await redisClient.hSet(cacheDir.key, cacheDir.field, fakeJson());

    const firstResult = await redisCacheService.deleteByKey(cacheDir.key);
    const secondResult = await redisCacheService.deleteByKey(cacheDir.key);

    expect(firstResult).toBe(1);
    expect(secondResult).toBe(0);
  });

  it('a queued invalidation cannot overwrite a newer marker when it resumes', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.alphanumeric(),
    );
    const olderTime = faker.date.recent().getTime();
    const newerTime = olderTime + faker.number.int({ min: 1, max: 1000 });
    const markerKey = `invalidationTimeMs:${cacheDir.key}`;
    const resume = Promise.withResolvers<void>();
    const evalSha = vi.spyOn(redisClient, 'evalSha');
    evalSha.mockImplementationOnce(async (...args) => {
      await resume.promise;
      return redisClient.evalSha(...args);
    });
    const now = vi.spyOn(Date, 'now').mockReturnValue(olderTime);
    const queuedInvalidation = redisCacheService.deleteByKey(cacheDir.key);
    await vi.waitFor(() => expect(evalSha).toHaveBeenCalledOnce());

    let deadline: number;
    try {
      now.mockReturnValue(newerTime);
      await redisCacheService.deleteByKey(cacheDir.key);
      expect(await redisCacheService.getInvalidationTimeMs(cacheDir.key)).toBe(
        newerTime,
      );
      await redisClient.expire(
        markerKey,
        Math.floor(defaultExpirationTimeInSeconds / 2),
      );
      deadline = await redisClient.pExpireTime(markerKey);
      await redisClient.hSet(cacheDir.key, cacheDir.field, fakeJson());
    } finally {
      resume.resolve();
      try {
        await queuedInvalidation;
      } finally {
        now.mockRestore();
        evalSha.mockRestore();
      }
    }

    expect(await redisCacheService.getInvalidationTimeMs(cacheDir.key)).toBe(
      newerTime,
    );
    expect(await redisClient.exists(cacheDir.key)).toBe(0);
    expect(await redisClient.pExpireTime(markerKey)).toBe(deadline);
  });

  it('a newer invalidation renews the marker for the full configured TTL', async () => {
    const key = faker.string.alphanumeric();
    const invalidationKey = `invalidationTimeMs:${key}`;
    await redisClient.hSet(
      invalidationKey,
      '',
      faker.date.recent().getTime().toString(),
    );
    const shorterTtlSeconds = Math.floor(defaultExpirationTimeInSeconds / 2);
    await redisClient.expire(invalidationKey, shorterTtlSeconds);
    const startTime = Date.now();

    await redisCacheService.deleteByKey(key);

    expect(
      await redisCacheService.getInvalidationTimeMs(key),
    ).toBeGreaterThanOrEqual(startTime);
    const ttl = await redisClient.pTTL(invalidationKey);
    const fullTtlMs = defaultExpirationTimeInSeconds * 1000;
    expect(ttl).toBeGreaterThanOrEqual(
      fullTtlMs - (Date.now() - startTime) - 1,
    );
    expect(ttl).toBeLessThanOrEqual(fullTtlMs);
  });

  it('refuses values that were requested until the given time after a delete', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    const refuseForMs =
      defaultExpirationTimeInSeconds * 1_000 +
      faker.number.int({ min: 10_000, max: 60_000 });
    const start = Date.now();

    await redisCacheService.deleteByKey(cacheDir.key, refuseForMs);
    // Does not end it earlier
    await redisCacheService.deleteByKey(cacheDir.key);

    const until = await redisCacheService.getInvalidationTimeMs(cacheDir.key);
    expect(until).toBeGreaterThanOrEqual(start + refuseForMs);
    // The marker outlives the time that it holds
    expect(
      Date.now() +
        (await redisClient.pTTL(`invalidationTimeMs:${cacheDir.key}`)),
    ).toBeGreaterThan(Number(until));
    const store = (requestedAt: number): Promise<boolean> =>
      redisCacheService.hSetIfFresh(
        cacheDir,
        faker.string.alphanumeric(),
        defaultExpirationTimeInSeconds,
        requestedAt,
      );
    await expect(store(Number(until))).resolves.toBe(false);
    await expect(store(Number(until) + 1)).resolves.toBe(true);
  });

  it('Setting a field rethrows the Redis error and unlinks the key when the write is refused', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    // A string where the hash should be makes HSET fail with WRONGTYPE.
    await redisClient.set(cacheDir.key, faker.string.alphanumeric());

    await expect(
      redisCacheService.hSet(
        cacheDir,
        fakeJson(),
        faker.number.int({ min: 1 }),
      ),
    ).rejects.toThrow('WRONGTYPE');

    expect(await redisClient.exists(cacheDir.key)).toBe(0);
  });

  it('Deleting key still unlinks it and rethrows when the invalidation marker write is refused', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    const invalidationKey = `invalidationTimeMs:${cacheDir.key}`;
    await redisClient.hSet(cacheDir.key, cacheDir.field, fakeJson());
    // A string where the marker hash should be makes the HGET of the script
    // fail with WRONGTYPE, while the UNLINK in the same script still applies.
    await redisClient.set(invalidationKey, faker.string.alphanumeric());

    await expect(redisCacheService.deleteByKey(cacheDir.key)).rejects.toThrow(
      'WRONGTYPE',
    );

    expect(await redisClient.exists(cacheDir.key)).toBe(0);
    expect(await redisClient.pTTL(invalidationKey)).toBeGreaterThan(0);
  });

  it('Sends the source of a script only until Redis holds it', async () => {
    await redisCacheService.deleteByKey(faker.string.uuid());
    const evalScript = vi.spyOn(redisClient, 'eval');

    await redisCacheService.deleteByKey(faker.string.uuid());

    expect(evalScript).not.toHaveBeenCalled();
    evalScript.mockRestore();
  });

  it('Deletes requested together share one script call and settle on their own', async () => {
    const [present, missing, refused] = faker.helpers.multiple(
      () => faker.string.uuid(),
      { count: 3 },
    );
    await redisClient.hSet(present, '', fakeJson());
    await redisClient.hSet(refused, '', fakeJson());
    await redisClient.set(
      `invalidationTimeMs:${refused}`,
      faker.string.alphanumeric(),
    );
    // Load the script, so that the deletes are one `evalSha`
    await redisCacheService.deleteByKey(faker.string.uuid());
    const evalSha = vi.spyOn(redisClient, 'evalSha');

    const results = await Promise.allSettled(
      [present, missing, refused].map((key) =>
        redisCacheService.deleteByKey(key),
      ),
    );

    expect(evalSha).toHaveBeenCalledOnce();
    evalSha.mockRestore();
    expect(results).toEqual([
      { status: 'fulfilled', value: 1 },
      { status: 'fulfilled', value: 0 },
      {
        status: 'rejected',
        reason: expect.objectContaining({
          message: expect.stringContaining('WRONGTYPE'),
        }),
      },
    ]);
    expect(await redisClient.exists([present, refused])).toBe(0);
    expect(
      await redisCacheService.getInvalidationTimeMs(missing),
    ).not.toBeNull();
  });

  it('Deleting key sets no invalidationTime when the default TTL is not positive', async () => {
    defaultExpirationTimeInSeconds = 0;
    const target = new RedisCacheService(
      redisClient,
      mockLoggingService,
      mockConfigurationService,
      keyPrefix,
    );
    const key = faker.string.uuid();
    await redisClient.hSet(key, '', fakeJson());

    await expect(target.deleteByKey(key)).resolves.toBe(1);

    await expect(target.getInvalidationTimeMs(key)).resolves.toBeNull();
  });

  it('Only one of two concurrent deletes of a key reports it as removed', async () => {
    const key = faker.string.uuid();
    await redisClient.hSet(key, '', fakeJson());

    const results = await Promise.all([
      redisCacheService.deleteByKey(key),
      redisCacheService.deleteByKey(key),
    ]);

    expect(results).toEqual([1, 0]);
  });

  it('Deletes more keys at once than one script call takes', async () => {
    const keys = faker.helpers.multiple(() => faker.string.uuid(), {
      count: 250,
    });
    await Promise.all(keys.map((key) => redisClient.hSet(key, '', fakeJson())));
    const evalSha = vi.spyOn(redisClient, 'evalSha');

    await Promise.all(keys.map((key) => redisCacheService.deleteByKey(key)));

    expect(evalSha).toHaveBeenCalledTimes(3);
    chunk(keys, 100).forEach((batch, index) => {
      expect(evalSha).toHaveBeenNthCalledWith(
        index + 1,
        expect.any(String),
        expect.objectContaining({
          keys: batch.flatMap((key) => [key, `invalidationTimeMs:${key}`]),
        }),
      );
    });
    evalSha.mockRestore();
    expect(await redisClient.exists(keys)).toBe(0);
  });

  it('Deleting key fails fast while the client is offline and its offline queue is disabled', async () => {
    // Nothing listens on port 1, so the client stays open but never ready
    const offlineClient: RedisClientType = createClient({
      socket: { host: '127.0.0.1', port: 1 },
      disableOfflineQueue: true,
    });
    offlineClient.on('error', () => {});
    const connection = offlineClient.connect().catch(() => {});
    const target = new RedisCacheService(
      offlineClient,
      mockLoggingService,
      mockConfigurationService,
      keyPrefix,
    );

    try {
      await vi.waitFor(() => expect(offlineClient.isOpen).toBe(true));

      await expect(
        target.deleteByKey(faker.string.uuid()),
      ).rejects.toBeInstanceOf(ClientOfflineError);
    } finally {
      offlineClient.destroy();
      await connection;
    }
  });

  it('fills a cache entry and sets its expiry when no invalidation marker exists', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.alphanumeric(),
    );
    const value = fakeJson();
    const start = Date.now();

    expect(
      await redisCacheService.getInvalidationTimeMs(cacheDir.key),
    ).toBeNull();
    expect(
      await redisCacheService.hSetIfFresh(
        cacheDir,
        value,
        defaultExpirationTimeInSeconds,
        start,
      ),
    ).toBe(true);
    expect(await redisCacheService.hGet(cacheDir)).toBe(value);
    expect(await redisClient.ttl(cacheDir.key)).toBeGreaterThan(0);
  });

  it('conditionally fills a cache entry and preserves its existing expiry', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.alphanumeric(),
    );
    const ttl = defaultExpirationTimeInSeconds;
    const start = Date.now();
    const value = fakeJson();

    await redisCacheService.deleteByKey(cacheDir.key);
    expect(
      await redisCacheService.hSetIfFresh(cacheDir, value, ttl, start),
    ).toBe(false);
    expect(await redisCacheService.hGet(cacheDir)).toBeNull();

    const marker = await redisCacheService.getInvalidationTimeMs(cacheDir.key);
    expect(marker).not.toBeNull();
    expect(
      await redisCacheService.hSetIfFresh(cacheDir, value, ttl, Number(marker)),
    ).toBe(false);
    expect(await redisCacheService.hGet(cacheDir)).toBeNull();

    const freshStart = Number(marker) + 1;
    expect(
      await redisCacheService.hSetIfFresh(cacheDir, value, ttl, freshStart),
    ).toBe(true);
    expect(await redisCacheService.hGet(cacheDir)).toBe(value);

    const deadline = await redisClient.pExpireTime(cacheDir.key);
    expect(deadline).toBeGreaterThan(start);
    const replacement = fakeJson();
    expect(
      await redisCacheService.hSetIfFresh(
        cacheDir,
        replacement,
        ttl,
        freshStart,
      ),
    ).toBe(true);
    expect(await redisCacheService.hGet(cacheDir)).toBe(replacement);
    expect(await redisClient.pExpireTime(cacheDir.key)).toBe(deadline);
  });

  describe('hIncrementIfBelow', () => {
    it('admits at most the limit across concurrent increments', async () => {
      const cacheDir = new CacheDir(
        faker.string.alphanumeric(),
        faker.string.sample(),
      );
      const limit = faker.number.int({ min: 1, max: 10 });
      const attempts = limit + faker.number.int({ min: 5, max: 20 });
      const expireTime = faker.number.int({ min: 60, max: 1_000 });

      const results = await Promise.all(
        Array.from({ length: attempts }, () =>
          redisCacheService.hIncrementIfBelow(cacheDir, limit, expireTime),
        ),
      );

      const incremented = results.filter((result) => result.incremented);
      expect(incremented).toHaveLength(limit);
      expect(
        incremented.map(({ count }) => count).sort((a, b) => a - b),
      ).toEqual(Array.from({ length: limit }, (_, i) => i + 1));
      expect(results.filter((result) => !result.incremented)).toEqual(
        Array.from({ length: attempts - limit }, () => ({
          incremented: false,
          count: limit,
        })),
      );
      await expect(
        redisClient.hGet(cacheDir.key, cacheDir.field),
      ).resolves.toBe(limit.toString());
    });

    it('sets the expiry on the first increment only, without deviation', async () => {
      const cacheDir = new CacheDir(
        faker.string.alphanumeric(),
        faker.string.sample(),
      );
      const limit = faker.number.int({ min: 2 });
      const expireTime = faker.number.int({ min: 100, max: 1_000 });
      const shortenedExpireTime = faker.number.int({
        min: 10,
        max: expireTime - 1,
      });

      await redisCacheService.hIncrementIfBelow(cacheDir, limit, expireTime);
      await redisClient.expire(cacheDir.key, shortenedExpireTime);
      await redisCacheService.hIncrementIfBelow(cacheDir, limit, expireTime);

      const ttl = await redisClient.ttl(cacheDir.key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(shortenedExpireTime);
    });

    it('increments a counter stored before as a hash field', async () => {
      const cacheDir = new CacheDir(
        faker.string.alphanumeric(),
        faker.string.sample(),
      );
      const initial = faker.number.int({ min: 1, max: 5 });
      const expireTime = faker.number.int({ min: 60, max: 1_000 });
      await redisCacheService.hSet(cacheDir, initial.toString(), expireTime);

      const result = await redisCacheService.hIncrementIfBelow(
        cacheDir,
        initial + 1,
        expireTime,
      );

      expect(result).toEqual({ incremented: true, count: initial + 1 });
    });

    it('does not increment a counter at a limit of zero', async () => {
      const cacheDir = new CacheDir(
        faker.string.alphanumeric(),
        faker.string.sample(),
      );

      const result = await redisCacheService.hIncrementIfBelow(
        cacheDir,
        0,
        faker.number.int({ min: 60, max: 1_000 }),
      );

      expect(result).toEqual({ incremented: false, count: 0 });
      await expect(redisClient.exists(cacheDir.key)).resolves.toBe(0);
    });
  });

  describe('hDecrementIfPositive', () => {
    it('decrements the counter and keeps its expiry', async () => {
      const cacheDir = new CacheDir(
        faker.string.alphanumeric(),
        faker.string.sample(),
      );
      const limit = faker.number.int({ min: 2 });
      const expireTime = faker.number.int({ min: 100, max: 1_000 });
      await redisCacheService.hIncrementIfBelow(cacheDir, limit, expireTime);
      await redisCacheService.hIncrementIfBelow(cacheDir, limit, expireTime);

      await redisCacheService.hDecrementIfPositive(cacheDir);

      await expect(
        redisClient.hGet(cacheDir.key, cacheDir.field),
      ).resolves.toBe('1');
      const ttl = await redisClient.ttl(cacheDir.key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(expireTime);
    });

    it('does not take the counter below zero', async () => {
      const cacheDir = new CacheDir(
        faker.string.alphanumeric(),
        faker.string.sample(),
      );
      await redisCacheService.hIncrementIfBelow(
        cacheDir,
        faker.number.int({ min: 1 }),
        faker.number.int({ min: 60, max: 1_000 }),
      );

      await redisCacheService.hDecrementIfPositive(cacheDir);
      await redisCacheService.hDecrementIfPositive(cacheDir);

      await expect(
        redisClient.hGet(cacheDir.key, cacheDir.field),
      ).resolves.toBe('0');
    });

    it('does not create a missing counter', async () => {
      const cacheDir = new CacheDir(
        faker.string.alphanumeric(),
        faker.string.sample(),
      );

      await redisCacheService.hDecrementIfPositive(cacheDir);

      await expect(redisClient.exists(cacheDir.key)).resolves.toBe(0);
    });
  });

  it('When Module gets destroyed, redis connection is closed', async () => {
    await redisCacheService.onApplicationShutdown();

    // Connection is closed, this is expected to throw an error
    await expect(redisCacheService.ping()).rejects.toThrow();
    // Connection is reopened after this test execution
    redisClient = await redisClientFactory({ database: redisDatabase });
  });

  it('closes the connection if Redis does not answer', async () => {
    const { host, port } = configuration().redis;
    let isSilent = false;
    const server = createServer((socket) => {
      const redis = connect(Number(port), host);
      socket.on('data', (data) => !isSilent && redis.write(data));
      redis.on('data', (data) => socket.write(data));
      socket.on('close', () => redis.destroy());
    });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const client: RedisClientType = createClient({
      socket: { port: (server.address() as AddressInfo).port },
    });
    client.on('error', () => {});
    await client.connect();
    const target = new RedisCacheService(
      client,
      mockLoggingService,
      mockConfigurationService,
      keyPrefix,
    );
    isSilent = true;

    await target.onApplicationShutdown();

    expect(client.isOpen).toBe(false);
    expect(mockLoggingService.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'Forcing Redis connection close' }),
    );
    // Waits until the client has closed its socket
    server.close();
    await once(server, 'close');
  });

  it('cancels a pending connection', async () => {
    const server = createServer();
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const client: RedisClientType = createClient({
      socket: { port: (server.address() as AddressInfo).port },
    });
    client.on('error', () => {});
    // Never ready, as the server does not answer
    client.connect().catch(() => {});
    await once(server, 'connection');
    const target = new RedisCacheService(
      client,
      mockLoggingService,
      mockConfigurationService,
      keyPrefix,
    );

    await target.onApplicationShutdown();

    expect(client.isOpen).toBe(false);
    // Waits until the client has closed its socket
    server.close();
    await once(server, 'close');
  });

  it('creates a missing key and increments its value', async () => {
    const expireTime = faker.number.int({ min: 1, max: maxTtlDeviated });
    const maxExpireTime = offsetByPercentage(
      expireTime,
      defaultExpirationDeviatePercent,
    );
    const key = faker.string.alphanumeric();

    const firstResult = await redisCacheService.increment(key, expireTime);

    const ttl = await redisClient.ttl(key);
    expect(firstResult).toEqual(1);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(maxExpireTime);
  });

  it('increments the value of an existing key', async () => {
    const expireTime = faker.number.int({ min: 1, max: maxTtlDeviated });
    const maxExpireTime = offsetByPercentage(
      expireTime,
      defaultExpirationDeviatePercent,
    );
    const key = faker.string.alphanumeric();
    const initialValue = faker.number.int({ min: 100 });
    await redisClient.set(key, initialValue, { EX: expireTime });

    for (let i = 1; i <= 5; i++) {
      const result = await redisCacheService.increment(key, undefined);
      expect(result).toEqual(initialValue + i);
    }

    const ttl = await redisClient.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(maxExpireTime);
  });

  it('sets and gets the value of a counter key', async () => {
    const key = faker.string.alphanumeric();
    const value = faker.number.int({ min: 100 });
    await redisCacheService.setCounter(key, value, maxTtlDeviated);

    const result = await redisCacheService.getCounter(key);
    expect(result).toEqual(value);
  });

  it('a second setCounter overwrites the first', async () => {
    const key = faker.string.alphanumeric();
    const value = faker.number.int({ min: 100 });
    await redisCacheService.setCounter(key, value, maxTtlDeviated);
    await redisCacheService.setCounter(key, value + 1, maxTtlDeviated);

    const result = await redisCacheService.getCounter(key);
    expect(result).toEqual(value + 1);
  });

  it('setCounter, increment and getCounter use the same prefixed key', async () => {
    const prefix = faker.string.alpha(8);
    const prefixedService = new RedisCacheService(
      redisClient,
      mockLoggingService,
      mockConfigurationService,
      prefix,
    );
    const key = faker.string.alphanumeric();
    const value = faker.number.int({ min: 100 });

    await prefixedService.setCounter(key, value, maxTtlDeviated);
    await prefixedService.increment(key, maxTtlDeviated);

    expect(await prefixedService.getCounter(key)).toEqual(value + 1);
    expect(await redisClient.get(`${prefix}-${key}`)).toEqual(`${value + 1}`);
    expect(await redisClient.exists(key)).toEqual(0);
  });

  it('sets and gets the value of a zero-value counter', async () => {
    const key = faker.string.alphanumeric();
    await redisCacheService.setCounter(key, 0, maxTtlDeviated);

    const result = await redisCacheService.getCounter(key);
    expect(result).toEqual(0);

    await redisCacheService.increment(key, undefined);
    await redisCacheService.increment(key, undefined);
    await redisCacheService.increment(key, undefined);

    const result2 = await redisCacheService.getCounter(key);
    expect(result2).toEqual(3);
  });

  it('increments and gets the value of an existing non-zero counter', async () => {
    const key = faker.string.alphanumeric();
    const value = faker.number.int({ min: 100 });
    await redisCacheService.setCounter(key, value, MAX_TTL);

    await redisCacheService.increment(key, undefined);
    await redisCacheService.increment(key, undefined);
    await redisCacheService.increment(key, undefined);

    const result = await redisCacheService.getCounter(key);
    expect(result).toEqual(value + 3);
  });

  it('returns null for a non-numeric counter value', async () => {
    const key = faker.string.alphanumeric();
    await redisClient.set(key, faker.string.sample());

    const result = await redisCacheService.getCounter(key);
    expect(result).toBeNull();
  });

  it('stores a key for MAX_TTL seconds', async () => {
    const key = faker.string.alphanumeric();
    const value = faker.string.sample();

    try {
      await redisCacheService.hSet(new CacheDir(key, ''), value, MAX_TTL, 0);
    } catch (err) {
      console.error(err);
      throw new Error('Should not throw');
    }

    const storedValue = await redisClient.hGet(key, '');
    const ttl = await redisClient.ttl(key);
    expect(storedValue).toEqual(value);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
  });

  it('Setting key with TTL larger than MAX_TTL enforces MAX_TTL limit', async () => {
    const cacheDir = new CacheDir(
      faker.string.alphanumeric(),
      faker.string.sample(),
    );
    const value = fakeJson();
    const expireTime = MAX_TTL + faker.number.int({ min: 1000, max: 10000 });

    await redisCacheService.hSet(cacheDir, value, expireTime, 0);

    const storedValue = await redisClient.hGet(cacheDir.key, cacheDir.field);
    const ttl = await redisClient.ttl(cacheDir.key);
    expect(storedValue).toEqual(value);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(MAX_TTL);
  });

  it('Increment with TTL larger than MAX_TTL enforces MAX_TTL limit', async () => {
    const key = faker.string.alphanumeric();
    const expireTime = MAX_TTL + faker.number.int({ min: 1000, max: 10000 });

    await redisCacheService.increment(key, expireTime, 0);

    const ttl = await redisClient.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(MAX_TTL);
  });

  it('SetCounter with TTL larger than MAX_TTL enforces MAX_TTL limit', async () => {
    const key = faker.string.alphanumeric();
    const value = faker.number.int({ min: 1, max: 100 });
    const expireTime = MAX_TTL + faker.number.int({ min: 1000, max: 10000 });

    await redisCacheService.setCounter(key, value, expireTime, 0);

    const ttl = await redisClient.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(MAX_TTL);
  });
});
