// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  createTestApplication,
  initTestApplication,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import { IConfigurationService } from '#/config/configuration.service.interface';

describe('HooksController', () => {
  describe('POST /v1/hooks/events', () => {
    let app: INestApplication<Server>;
    let authToken: string;
    let configurationService: IConfigurationService;

    beforeAll(async () => {
      const moduleFixture = await createTestModule();

      app = createTestApplication(moduleFixture);

      configurationService = moduleFixture.get(IConfigurationService);
      authToken = configurationService.getOrThrow('auth.token');

      await initTestApplication(app);
    });

    afterAll(async () => {
      await app?.close();
    });

    it('should accept a non-config event', async () => {
      const payload = {
        type: 'INCOMING_TOKEN',
        tokenAddress: faker.finance.ethereumAddress(),
        txHash: faker.string.hexadecimal({ length: 32 }),
        trusted: true,
      };
      const safeAddress = faker.finance.ethereumAddress();
      const chainId = faker.string.numeric();
      const data = {
        address: safeAddress,
        chainId: chainId,
        ...payload,
      };

      await request(app.getHttpServer())
        .post(`/v1/hooks/events`)
        .set('Authorization', `Basic ${authToken}`)
        .send(data)
        .expect(202);
    });

    it('should throw an error if authorization is not sent in the request headers', async () => {
      await request(app.getHttpServer())
        .post(`/v1/hooks/events`)
        .send({})
        .expect(403);
    });
  });
});
