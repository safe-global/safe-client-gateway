// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { MockedObject } from 'vitest';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import configuration from '#/config/entities/__tests__/configuration';
import { TestIdentityApiModule } from '#/datasources/locking-api/__tests__/test.identity-api.module';
import { IdentityApiModule } from '#/datasources/locking-api/identity-api.module';
import { IIdentityApi } from '#/domain/interfaces/identity-api.interface';
import { eligibilityBuilder } from '#/modules/community/domain/entities/__tests__/eligibility.builder';
import { eligibilityRequestBuilder } from '#/modules/community/domain/entities/__tests__/eligibility-request.builder';

describe('Community Controller', () => {
  let app: INestApplication<Server>;
  let identityApi: MockedObject<IIdentityApi>;

  beforeAll(async () => {
    const moduleFixture = await createTestModule({
      config: configuration,
      modules: [
        {
          originalModule: IdentityApiModule,
          testModule: TestIdentityApiModule,
        },
      ],
    });

    identityApi = moduleFixture.get(IIdentityApi);

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  describe('POST /community/eligibility', () => {
    it('should return the eligibility check result', async () => {
      const eligibilityRequest = eligibilityRequestBuilder().build();
      const eligibility = eligibilityBuilder().build();
      identityApi.checkEligibility.mockResolvedValue(eligibility);

      await request(app.getHttpServer())
        .post(`/v1/community/eligibility`)
        .send(eligibilityRequest)
        .expect(200)
        .expect(eligibility);

      expect(identityApi.checkEligibility).toHaveBeenCalledTimes(1);
      expect(identityApi.checkEligibility).toHaveBeenCalledWith(
        eligibilityRequest,
      );
    });

    it('should return isAllowed:false and isVpn:false if an error occurs during eligibility check', async () => {
      const eligibilityRequest = eligibilityRequestBuilder().build();
      identityApi.checkEligibility.mockImplementation(() => {
        throw new Error('identityApi.checkEligibility() runtime error');
      });
      const expected = eligibilityBuilder()
        .with('requestId', eligibilityRequest.requestId)
        .with('isAllowed', false)
        .with('isVpn', false)
        .build();

      await request(app.getHttpServer())
        .post(`/v1/community/eligibility`)
        .send(eligibilityRequest)
        .expect(200)
        .expect(expected);

      expect(identityApi.checkEligibility).toHaveBeenCalledTimes(1);
      expect(identityApi.checkEligibility).toHaveBeenCalledWith(
        eligibilityRequest,
      );
    });
  });
});
