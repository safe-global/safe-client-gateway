// SPDX-License-Identifier: FSL-1.1-MIT

import { type Server } from 'node:http';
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
import { checkGuardIsApplied } from '#/__tests__/util/check-guard';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import {
  type INetworkService,
  NetworkService,
} from '#/datasources/network/network.service.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { mockSafeDeployments } from '#/modules/counterfactual-safes/routes/__tests__/safe-deployment.network.mock';
import { CounterfactualSafesController } from '#/modules/counterfactual-safes/routes/counterfactual-safes.controller';
import { createCounterfactualSafeDtoBuilder } from '#/modules/counterfactual-safes/routes/entities/__tests__/create-counterfactual-safe.dto.builder';
import type { CreateCounterfactualSafeDto } from '#/modules/counterfactual-safes/routes/entities/create-counterfactual-safe.dto.entity';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';

function buildCounterfactualSafe(
  chainId?: string,
): CreateCounterfactualSafeDto {
  return createCounterfactualSafeDtoBuilder()
    .with('chainId', chainId ?? chainBuilder().build().chainId)
    .build();
}

describe('CounterfactualSafesController', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let networkService: MockedObject<INetworkService>;
  let safeConfigUrl: string;

  beforeAll(async () => {
    vi.resetAllMocks();

    const defaultConfiguration = configuration();
    const testConfiguration = (): typeof defaultConfiguration => ({
      ...defaultConfiguration,
      features: {
        ...defaultConfiguration.features,
        auth: true,
        users: true,
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
      overridePostgresV2: false,
      modules: [
        {
          originalModule: NotificationsRepositoryV2Module,
          testModule: TestNotificationsRepositoryV2Module,
        },
      ],
    });

    jwtService = moduleFixture.get<IJwtService>(IJwtService);
    networkService = moduleFixture.get(NetworkService);
    safeConfigUrl = moduleFixture
      .get<IConfigurationService>(IConfigurationService)
      .getOrThrow('safeConfig.baseUri');

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  beforeEach(() => {
    mockSafeDeployments({ networkService, safeConfigUrl });
  });

  afterAll(async () => {
    await app.close();
  });

  it('should require authentication for every endpoint', () => {
    const endpoints = Object.values(
      CounterfactualSafesController.prototype,
    ) as Array<(...args: Array<any>) => unknown>;

    for (const fn of endpoints) {
      checkGuardIsApplied(AuthGuard, fn);
    }
  });

  describe('POST /v1/users/counterfactual-safes', () => {
    it('Should create a counterfactual safe', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const cfSafe = buildCounterfactualSafe();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe] })
        .expect(201);
    });

    it('Should create multiple counterfactual safes', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const cfSafe1 = buildCounterfactualSafe();
      const cfSafe2 = buildCounterfactualSafe();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe1, cfSafe2] })
        .expect(201);
    });

    it('Should be idempotent when the same user re-submits identical init params', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const cfSafe = buildCounterfactualSafe();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe] })
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe] })
        .expect(201);
    });

    it('Should return 422 and keep the stored Safe when the init params do not match the address', async () => {
      const authPayloadDto1 = siweAuthPayloadDtoBuilder().build();
      const accessToken1 = jwtService.sign(authPayloadDto1);
      const authPayloadDto2 = siweAuthPayloadDtoBuilder().build();
      const accessToken2 = jwtService.sign(authPayloadDto2);
      const cfSafe = buildCounterfactualSafe();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken1}`]);
      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken2}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken1}`])
        .send({ safes: [cfSafe] })
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken2}`])
        .send({
          safes: [
            {
              ...cfSafe,
              owners: [getAddress(faker.finance.ethereumAddress())],
            },
          ],
        })
        .expect(422);

      const getResponse = await request(app.getHttpServer())
        .get('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken1}`])
        .expect(200);
      expect(getResponse.body.safes[cfSafe.chainId]).toEqual([
        expect.objectContaining({
          address: cfSafe.address,
          owners: cfSafe.owners,
        }),
      ]);
      await request(app.getHttpServer())
        .get('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken2}`])
        .expect(200)
        .expect({ safes: {} });
    });

    it('Should return 422 and store nothing when the address does not match the init params', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const cfSafe = {
        ...buildCounterfactualSafe(),
        address: getAddress(faker.finance.ethereumAddress()),
      };

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe] })
        .expect(422);

      await request(app.getHttpServer())
        .get('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect({ safes: {} });
    });

    it('Should return 409 when the Safe is already deployed', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const cfSafe = buildCounterfactualSafe();
      mockSafeDeployments({
        networkService,
        safeConfigUrl,
        deployedSafes: [cfSafe.address],
      });

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe] })
        .expect(409);
    });

    it('Should return 503 and store nothing when the deployment check fails', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const cfSafe = buildCounterfactualSafe();
      mockSafeDeployments({
        networkService,
        safeConfigUrl,
        failingSafes: [cfSafe.address],
      });

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe] })
        .expect(503);

      await request(app.getHttpServer())
        .get('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect({ safes: {} });
    });

    it('Should allow a second user to attach to an existing counterfactual safe with matching init params', async () => {
      const authPayloadDto1 = siweAuthPayloadDtoBuilder().build();
      const accessToken1 = jwtService.sign(authPayloadDto1);
      const authPayloadDto2 = siweAuthPayloadDtoBuilder().build();
      const accessToken2 = jwtService.sign(authPayloadDto2);
      const cfSafe = buildCounterfactualSafe();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken1}`]);
      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken2}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken1}`])
        .send({ safes: [cfSafe] })
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken2}`])
        .send({ safes: [cfSafe] })
        .expect(201);

      const getResponse = await request(app.getHttpServer())
        .get('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken2}`])
        .expect(200);

      expect(getResponse.body.safes[cfSafe.chainId]).toHaveLength(1);
    });

    it('Should return 422 for invalid data (non-hex data field)', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const cfSafe = { ...buildCounterfactualSafe(), data: 'not-hex' };

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe] })
        .expect(422);
    });

    it('Should return 422 for invalid saltNonce', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const cfSafe = {
        ...buildCounterfactualSafe(),
        saltNonce: 'not-numeric',
      };

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe] })
        .expect(422);
    });

    it('Should return 422 for empty safes array', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [] })
        .expect(422);
    });

    it('Should return 403 if not authenticated', async () => {
      const cfSafe = buildCounterfactualSafe();

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .send({ safes: [cfSafe] })
        .expect(403);
    });
  });

  describe('GET /v1/users/counterfactual-safes', () => {
    it('Should return counterfactual safes grouped by chainId', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const cfSafe = buildCounterfactualSafe();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe] })
        .expect(201);

      const getResponse = await request(app.getHttpServer())
        .get('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      const chainId = cfSafe.chainId;
      expect(getResponse.body.safes).toBeDefined();
      expect(getResponse.body.safes[chainId]).toBeDefined();
      expect(getResponse.body.safes[chainId]).toHaveLength(1);
      expect(getResponse.body.safes[chainId][0]).toMatchObject({
        address: cfSafe.address,
        factoryAddress: cfSafe.factoryAddress,
        masterCopy: cfSafe.masterCopy,
        saltNonce: cfSafe.saltNonce,
        safeVersion: cfSafe.safeVersion,
        threshold: cfSafe.threshold,
        owners: cfSafe.owners,
        fallbackHandler: cfSafe.fallbackHandler,
        to: cfSafe.to,
        data: cfSafe.data,
        paymentReceiver: cfSafe.paymentReceiver,
      });
    });

    it('Should return empty safes for a user with none', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      const getResponse = await request(app.getHttpServer())
        .get('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(getResponse.body.safes).toEqual({});
    });

    it('Should not return safes created by another user', async () => {
      const authPayloadDto1 = siweAuthPayloadDtoBuilder().build();
      const accessToken1 = jwtService.sign(authPayloadDto1);
      const authPayloadDto2 = siweAuthPayloadDtoBuilder().build();
      const accessToken2 = jwtService.sign(authPayloadDto2);
      const cfSafe = buildCounterfactualSafe();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken1}`]);
      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken2}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken1}`])
        .send({ safes: [cfSafe] })
        .expect(201);

      const getResponse = await request(app.getHttpServer())
        .get('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken2}`])
        .expect(200);

      expect(getResponse.body.safes).toEqual({});
    });

    it('Should return 403 if not authenticated', async () => {
      await request(app.getHttpServer())
        .get('/v1/users/counterfactual-safes')
        .expect(403);
    });
  });

  describe('DELETE /v1/users/counterfactual-safes', () => {
    it('Should delete a counterfactual safe', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const cfSafe = buildCounterfactualSafe();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [cfSafe] })
        .expect(201);

      await request(app.getHttpServer())
        .delete('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [{ chainId: cfSafe.chainId, address: cfSafe.address }],
        })
        .expect(204);

      const getResponse = await request(app.getHttpServer())
        .get('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(getResponse.body.safes).toEqual({});
    });

    it('Should return 404 when deleting non-existent safe', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const chain = chainBuilder().build();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);

      await request(app.getHttpServer())
        .delete('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(404);
    });

    it("Should not allow deleting a safe the caller isn't associated with", async () => {
      const authPayloadDto1 = siweAuthPayloadDtoBuilder().build();
      const accessToken1 = jwtService.sign(authPayloadDto1);
      const authPayloadDto2 = siweAuthPayloadDtoBuilder().build();
      const accessToken2 = jwtService.sign(authPayloadDto2);
      const cfSafe = buildCounterfactualSafe();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken1}`]);
      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken2}`]);

      await request(app.getHttpServer())
        .post('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken1}`])
        .send({ safes: [cfSafe] })
        .expect(201);

      await request(app.getHttpServer())
        .delete('/v1/users/counterfactual-safes')
        .set('Cookie', [`access_token=${accessToken2}`])
        .send({
          safes: [{ chainId: cfSafe.chainId, address: cfSafe.address }],
        })
        .expect(404);
    });

    it('Should return 403 if not authenticated', async () => {
      await request(app.getHttpServer())
        .delete('/v1/users/counterfactual-safes')
        .send({
          safes: [
            {
              chainId: '1',
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(403);
    });
  });
});
