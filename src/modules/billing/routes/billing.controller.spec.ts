// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { MockedObject } from 'vitest';
import {
  createTestApplication,
  initTestApplication,
  type TestApplication,
} from '#/__tests__/test-app.provider';
import { checkoutSessionResultBuilder } from '#/datasources/billing-api/entities/__tests__/checkout-session.builder';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { BillingController } from '#/modules/billing/routes/billing.controller';
import { BillingService } from '#/modules/billing/routes/billing.service';
import { BillingWebhookAuthGuard } from '#/modules/billing/routes/guards/billing-webhook-auth.guard';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { ElevationGuard } from '#/routes/common/auth/elevation.guard';
import { ZodErrorFilter } from '#/routes/common/filters/zod-error.filter';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

const billingService = {
  getSessionUrl: vi.fn(),
  createCheckoutUrl: vi.fn(),
} as unknown as MockedObject<BillingService>;

const spacesRepository = {
  findIdByUuid: vi.fn(),
} as unknown as MockedObject<ISpacesRepository>;

// The service branches are in billing.service.spec.ts; this covers the route validation.
describe('BillingController', () => {
  let app: TestApplication;
  const spaceUuid = fakeUuid();

  beforeAll(async () => {
    const passingGuard = { canActivate: (): true => true };
    const moduleFixture = await Test.createTestingModule({
      controllers: [BillingController],
      providers: [
        { provide: BillingService, useValue: billingService },
        { provide: ISpacesRepository, useValue: spacesRepository },
        { provide: APP_FILTER, useClass: ZodErrorFilter },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue(passingGuard)
      .overrideGuard(ElevationGuard)
      .useValue(passingGuard)
      .overrideGuard(BillingWebhookAuthGuard)
      .useValue(passingGuard)
      .compile();

    app = createTestApplication(moduleFixture);
    await initTestApplication(app);
  });

  beforeEach(() => {
    spacesRepository.findIdByUuid.mockResolvedValue(faker.number.int());
    billingService.getSessionUrl.mockResolvedValue({
      url: faker.internet.url(),
    });
    billingService.createCheckoutUrl.mockResolvedValue(
      checkoutSessionResultBuilder().build(),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  describe.each([
    {
      route: 'session-url',
      path: (): string => `/v1/billing/spaces/${spaceUuid}/session-url`,
      handler: billingService.getSessionUrl,
    },
    {
      route: 'checkout-url',
      path: (): string =>
        `/v1/billing/spaces/${spaceUuid}/payment-links/${faker.string.alphanumeric(16)}/checkout-url`,
      handler: billingService.createCheckoutUrl,
    },
  ])('returnUrl of $route', ({ path, handler }) => {
    it('should pass an absolute URL on unchanged', async () => {
      const returnUrl = `${faker.internet.url({ appendSlash: false })}/spaces?spaceId=${spaceUuid}&sessionId={CHECKOUT_SESSION_ID}`;

      await request(app.getHttpServer())
        .get(path())
        .query({ returnUrl })
        .expect(200);

      expect(handler).toHaveBeenCalledWith(
        expect.objectContaining({ returnUrl }),
      );
    });

    it.each([
      { reason: 'missing', query: {} },
      { reason: 'empty', query: { returnUrl: '' } },
      {
        reason: 'a relative path',
        query: { returnUrl: `/${faker.word.noun()}` },
      },
      {
        reason: 'over 2048 characters',
        query: {
          returnUrl: `${faker.internet.url()}?q=${faker.string.alpha(2048)}`,
        },
      },
      {
        reason: 'a URL with a control character',
        query: { returnUrl: `${faker.internet.url()}\n` },
      },
    ])('should return 422 when it is $reason', async ({ query }) => {
      await request(app.getHttpServer()).get(path()).query(query).expect(422);

      expect(handler).not.toHaveBeenCalled();
    });
  });
});
