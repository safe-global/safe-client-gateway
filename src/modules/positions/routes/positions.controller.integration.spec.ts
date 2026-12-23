// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import configuration from '#/config/entities/__tests__/configuration';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import {
  type INetworkService,
  NetworkService,
} from '#/datasources/network/network.service.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { rawify } from '#/validation/entities/raw.entity';

describe('Positions Controller', () => {
  const rateLimitMax = faker.number.int({ min: 2, max: 4 });
  let app: INestApplication<Server>;
  let networkService: MockedObject<INetworkService>;
  let safeConfigUrl: string;
  let zerionBaseUri: string;
  let fiatCode: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    const defaultConfiguration = configuration();
    const testConfiguration = (): typeof defaultConfiguration => ({
      ...defaultConfiguration,
      features: {
        ...defaultConfiguration.features,
        zerionPositions: true,
      },
      positions: {
        ...defaultConfiguration.positions,
        rateLimit: {
          ...defaultConfiguration.positions.rateLimit,
          max: rateLimitMax,
        },
      },
    });
    safeConfigUrl = defaultConfiguration.safeConfig.baseUri;
    zerionBaseUri = defaultConfiguration.balances.providers.zerion.baseUri;
    fiatCode = faker.helpers.arrayElement(
      defaultConfiguration.balances.providers.zerion.currencies,
    );

    const moduleFixture = await createTestModule({
      config: testConfiguration,
    });
    networkService = moduleFixture.get(NetworkService);
    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterEach(async () => {
    await app.close();
  });

  const zerionPositionsUrl = (safeAddress: Address): string =>
    `${zerionBaseUri}/v1/wallets/${safeAddress}/positions/`;

  it('GET /v1/chains/:chainId/safes/:safeAddress/positions/:fiatCode returns 429 once the rate limit is reached, without calling Zerion', async () => {
    const chain = chainBuilder().with('isTestnet', false).build();
    const safeAddresses = Array.from({ length: rateLimitMax + 1 }, () =>
      getAddress(faker.finance.ethereumAddress()),
    );
    const blockedSafeAddress = safeAddresses[rateLimitMax];
    networkService.get.mockImplementation(({ url }) => {
      if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
        return Promise.resolve({ data: rawify(chain), status: 200 });
      }
      if (
        safeAddresses.some((address) => url === zerionPositionsUrl(address))
      ) {
        return Promise.resolve({ data: rawify({ data: [] }), status: 200 });
      }
      return Promise.reject(
        new NetworkResponseError(new URL(url), {
          status: 404,
        } as Response),
      );
    });

    for (const safeAddress of safeAddresses.slice(0, rateLimitMax)) {
      await request(app.getHttpServer())
        .get(
          `/v1/chains/${chain.chainId}/safes/${safeAddress}/positions/${fiatCode}`,
        )
        .expect(200);
      expect(networkService.get).toHaveBeenCalledWith(
        expect.objectContaining({ url: zerionPositionsUrl(safeAddress) }),
      );
    }
    await request(app.getHttpServer())
      .get(
        `/v1/chains/${chain.chainId}/safes/${blockedSafeAddress}/positions/${fiatCode}`,
      )
      .expect(429);

    expect(networkService.get).not.toHaveBeenCalledWith(
      expect.objectContaining({ url: zerionPositionsUrl(blockedSafeAddress) }),
    );
  });

  it('GET /v1/chains/:chainId/safes/:safeAddress/positions/:fiatCode serves the cached positions when the query contains refresh=true', async () => {
    const chain = chainBuilder().with('isTestnet', false).build();
    const safeAddress = getAddress(faker.finance.ethereumAddress());
    const path = `/v1/chains/${chain.chainId}/safes/${safeAddress}/positions/${fiatCode}`;
    networkService.get.mockImplementation(({ url }) => {
      if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
        return Promise.resolve({ data: rawify(chain), status: 200 });
      }
      if (url === zerionPositionsUrl(safeAddress)) {
        return Promise.resolve({ data: rawify({ data: [] }), status: 200 });
      }
      return Promise.reject(
        new NetworkResponseError(new URL(url), {
          status: 404,
        } as Response),
      );
    });

    await request(app.getHttpServer()).get(path).expect(200);
    await request(app.getHttpServer())
      .get(path)
      .query({ refresh: true })
      .expect(200);

    const zerionCalls = networkService.get.mock.calls.filter(
      ([{ url }]) => url === zerionPositionsUrl(safeAddress),
    );
    expect(zerionCalls).toHaveLength(1);
  });
});
