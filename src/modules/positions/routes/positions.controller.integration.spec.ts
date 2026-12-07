// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import configuration from '#/config/entities/__tests__/configuration';
import {
  type INetworkService,
  NetworkService,
} from '#/datasources/network/network.service.interface';

describe('Positions Controller', () => {
  const rateLimitMax = faker.number.int({ min: 2, max: 4 });
  let app: INestApplication<Server>;
  let networkService: MockedObject<INetworkService>;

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

  it('GET /v1/chains/:chainId/safes/:safeAddress/positions/:fiatCode returns 429 once the rate limit is reached, without calling Zerion', async () => {
    const invalidChainId = faker.string.alpha({ length: 5 });
    const fiatCode = faker.finance.currencyCode();

    for (let i = 0; i < rateLimitMax; i++) {
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      await request(app.getHttpServer())
        .get(
          `/v1/chains/${invalidChainId}/safes/${safeAddress}/positions/${fiatCode}`,
        )
        .expect(422);
    }
    await request(app.getHttpServer())
      .get(
        `/v1/chains/${invalidChainId}/safes/${getAddress(faker.finance.ethereumAddress())}/positions/${fiatCode}`,
      )
      .expect(429);

    expect(networkService.get).not.toHaveBeenCalled();
  });
});
