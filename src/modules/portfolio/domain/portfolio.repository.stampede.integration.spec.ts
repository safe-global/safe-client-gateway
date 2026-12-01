// SPDX-License-Identifier: FSL-1.1-MIT

import { appendFileSync } from 'node:fs';
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { redisClientFactory } from '#/__tests__/redis-client.factory';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import type { RedisClientType } from '#/datasources/cache/cache.module';
import { RedisCacheService } from '#/datasources/cache/redis.cache.service';
import type { ILoggingService } from '#/logging/logging.interface';
import { portfolioBuilder } from '#/modules/portfolio/domain/entities/__tests__/portfolio.builder';
import { PortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository';
import type { IPortfolioApi } from '#/modules/portfolio/interfaces/portfolio-api.interface';
import type { ZerionCacheService } from '#/modules/zerion/datasources/zerion-cache.service';
import { rawify } from '#/validation/entities/raw.entity';

const ZERION_LATENCY_MS = 150;
const WALLETS = 20;
const REPORT = process.env.POC_REPORT ?? '/dev/null';

const logging: MockedObject<ILoggingService> = {
  info: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
};

describe('PortfolioRepository across pods sharing one Redis', () => {
  const clients: Array<RedisClientType> = [];
  let zerionCalls: Array<string>;
  let throttleFirstCalls: number;

  const zerion = (): IPortfolioApi =>
    ({
      getPortfolio: vi.fn(async ({ address }) => {
        zerionCalls.push(address);
        await new Promise((resolve) => setTimeout(resolve, ZERION_LATENCY_MS));
        if (throttleFirstCalls > 0) {
          throttleFirstCalls -= 1;
          throw new Error('429 Your request had been throttled');
        }
        return rawify(portfolioBuilder().build());
      }),
    }) as unknown as IPortfolioApi;

  const pod = async (): Promise<PortfolioRepository> => {
    const client = await redisClientFactory({ database: 14 });
    clients.push(client);
    const config = new FakeConfigurationService();
    config.set('expirationTimeInSeconds.default', 60);
    config.set('expirationTimeInSeconds.deviatePercent', 0);
    config.set('portfolio.cache.ttlSeconds', 10);
    config.set('portfolio.cache.afterTransactionTtlSeconds', 120);
    config.set('portfolio.filters.dustThresholdUsd', 1);
    return new PortfolioRepository(
      zerion(),
      new RedisCacheService(client, logging, config, ''),
      config,
      {} as ZerionCacheService,
    );
  };

  beforeEach(async () => {
    zerionCalls = [];
    throttleFirstCalls = 0;
    const admin = await redisClientFactory({ database: 14 });
    await admin.flushDb();
    await admin.quit();
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.quit()));
  });

  const askAll = async (
    pods: Array<PortfolioRepository>,
    wallets: Array<`0x${string}`>,
  ): Promise<{ ok: number; failed: number; slowestMs: number }> => {
    const durations: Array<number> = [];
    const results = await Promise.allSettled(
      pods.flatMap((repository) =>
        wallets.map(async (address) => {
          const t = Date.now();
          await repository.getPortfolioSnapshot({
            address,
            fiatCode: 'USD',
            trusted: true,
            isTestnet: false,
          });
          durations.push(Date.now() - t);
        }),
      ),
    );
    return {
      ok: results.filter((r) => r.status === 'fulfilled').length,
      failed: results.filter((r) => r.status === 'rejected').length,
      slowestMs: Math.max(0, ...durations),
    };
  };

  it.each([1, 2, 8])(
    'pays one Zerion call per wallet when %i pods ask for the same wallets at once',
    async (podCount) => {
      const pods = await Promise.all(
        Array.from({ length: podCount }, () => pod()),
      );
      const wallets = Array.from({ length: WALLETS }, () =>
        getAddress(faker.finance.ethereumAddress()),
      );

      const result = await askAll(pods, wallets);

      appendFileSync(
        REPORT,
        `${podCount} pods x ${WALLETS} wallets: ${zerionCalls.length} Zerion calls, ${result.ok} answered, slowest ${result.slowestMs} ms\n`,
      );
      expect(result.ok).toBe(podCount * WALLETS);
      expect(zerionCalls).toHaveLength(WALLETS);
    },
  );

  it('lets waiting pods fetch themselves when the first fetch fails', async () => {
    const pods = await Promise.all([pod(), pod()]);
    const wallets = [getAddress(faker.finance.ethereumAddress())];
    throttleFirstCalls = 1;

    const result = await askAll(pods, wallets);

    appendFileSync(
      REPORT,
      `first fetch throttled, 2 pods x 1 wallet: ${zerionCalls.length} Zerion calls, ${result.ok} answered, ${result.failed} failed, slowest ${result.slowestMs} ms\n`,
    );
    expect(result.failed).toBe(1);
    expect(result.ok).toBe(1);
  });

  it('does not stall a refetch right after a cache clear', async () => {
    const [podA, podB] = await Promise.all([pod(), pod()]);
    const address = getAddress(faker.finance.ethereumAddress());
    const args = { address, fiatCode: 'USD', trusted: true, isTestnet: false };
    await podA.getPortfolioSnapshot(args);
    const admin = await redisClientFactory({ database: 14 });
    clients.push(admin);
    // A transaction event or DELETE /v1/portfolio drops the entry
    const keys = await admin.keys(`*${address}*`);
    const entryKeys = keys.filter((key) => !key.endsWith('_fetching'));
    await Promise.all(entryKeys.map((key) => admin.del(key)));

    const started = Date.now();
    await podB.getPortfolioSnapshot(args);
    const refetchMs = Date.now() - started;

    appendFileSync(
      REPORT,
      `refetch right after a clear: ${zerionCalls.length} Zerion calls, refetch took ${refetchMs} ms\n`,
    );
    expect(zerionCalls).toHaveLength(2);
    expect(refetchMs).toBeLessThan(1_000);
  });
});
