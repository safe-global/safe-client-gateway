// SPDX-License-Identifier: FSL-1.1-MIT

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import type postgres from 'postgres';
import request from 'supertest';
import { getAddress } from 'viem';
import { TestDbFactory } from '#/__tests__/db.factory';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import configuration from '#/config/entities/__tests__/configuration';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import {
  oidcAuthPayloadDtoBuilder,
  siweAuthPayloadDtoBuilder,
} from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { safeTxHashBuilder } from '#/modules/space-transaction-notes/domain/entities/__tests__/space-transaction-note.builder';
import { spaceSettingsBuilder } from '#/modules/spaces/domain/entities/__tests__/space-settings.builder';
import { proposeTransactionDtoBuilder } from '#/modules/transactions/routes/entities/__tests__/propose-transaction.dto.builder';
import { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import { ELEVATION_REQUIRED_ERROR } from '#/routes/common/auth/elevation.guard';
import { fakeEmailAddress } from '#/validation/entities/schemas/__tests__/email-address.builder';

// Deliberately not the production default (30 minutes), so that a guard which
// ignored configuration and hardcoded the default would fail these tests.
const ELEVATION_WINDOW_SECONDS = 5 * 60;

type Method = 'post' | 'put' | 'patch' | 'delete' | 'get';

type Route = {
  name: string;
  method: Method;
  path: (spaceId: string) => string;
  body?: object;
};

/**
 * Every route that requires a fresh second factor, per Milestone 2 of the
 * Workspace 2FA plan.
 *
 * The line is drawn at what a stolen session could do to *other people*:
 * changing who has access to the Workspace, or changing state the whole
 * Workspace shares. Acting only on your own membership is not gated — see
 * {@link UNGATED_ROUTES}.
 *
 * Guards run before validation pipes, so the request bodies here only need to
 * exist — the assertions are about the elevation contract, not about each
 * route's own success path, which its own controller spec covers.
 */
const GATED_ROUTES: Array<Route> = [
  {
    name: 'POST /v1/spaces/:spaceId/members/invite',
    method: 'post',
    path: (id) => `/v1/spaces/${id}/members/invite`,
    body: { users: [] },
  },
  {
    name: 'PATCH /v1/spaces/:spaceId/members/:userId/role',
    method: 'patch',
    path: (id) => `/v1/spaces/${id}/members/1/role`,
    body: { role: 'MEMBER' },
  },
  {
    name: 'DELETE /v1/spaces/:spaceId/members/:userId',
    method: 'delete',
    path: (id) => `/v1/spaces/${id}/members/1`,
  },
  {
    name: 'PATCH /v1/spaces/:id',
    method: 'patch',
    path: (id) => `/v1/spaces/${id}`,
    body: { name: nameBuilder() },
  },
  {
    name: 'DELETE /v1/spaces/:id',
    method: 'delete',
    path: (id) => `/v1/spaces/${id}`,
  },
  // Sets the currency of every value the whole Workspace sees.
  {
    name: 'PATCH /v1/spaces/:spaceId/settings',
    method: 'patch',
    path: (id) => `/v1/spaces/${id}/settings`,
    body: spaceSettingsBuilder().build(),
  },
  // A stolen session could add an invite to a pending setup that the real
  // user later starts.
  {
    name: 'PUT /v1/spaces/:id/setup',
    method: 'put',
    path: (id) => `/v1/spaces/${id}/setup`,
    body: {},
  },
  {
    name: 'POST /v1/spaces/:spaceId/safes',
    method: 'post',
    path: (id) => `/v1/spaces/${id}/safes`,
    body: { safes: [] },
  },
  {
    name: 'DELETE /v1/spaces/:spaceId/safes',
    method: 'delete',
    path: (id) => `/v1/spaces/${id}/safes`,
    body: { safes: [] },
  },
  {
    name: 'PUT /v1/spaces/:spaceId/address-book',
    method: 'put',
    path: (id) => `/v1/spaces/${id}/address-book`,
    body: { items: [] },
  },
  {
    name: 'DELETE /v1/spaces/:spaceId/address-book/:address',
    method: 'delete',
    path: (id) =>
      `/v1/spaces/${id}/address-book/${getAddress(faker.finance.ethereumAddress())}`,
  },
  {
    name: 'PUT /v1/spaces/:spaceId/address-book/requests/:requestId/approve',
    method: 'put',
    path: (id) => `/v1/spaces/${id}/address-book/requests/1/approve`,
  },
  // Changes what the whole Workspace is billed, so gated like the rest despite
  // living under /v1/billing. Its sibling checkout-url route is gated below
  // for the same reason; the Stripe portal that can cancel is not gated yet,
  // that is pending.
  {
    name: 'PATCH /v1/billing/spaces/:spaceId/subscriptions/:subscriptionId',
    method: 'patch',
    path: (id) => `/v1/billing/spaces/${id}/subscriptions/sub_1`,
    body: { planId: 'price_1' },
  },
  {
    name: 'GET /v1/billing/spaces/:spaceId/payment-links/:paymentLinkId/checkout-url',
    method: 'get',
    path: (id) =>
      `/v1/billing/spaces/${id}/payment-links/link_1/checkout-url?returnUrl=https://example.com`,
  },
];

/**
 * Routes deliberately left ungated. Pinned here so that gating or un-gating a
 * Workspace route is always a conscious edit to this list, never a silent
 * side effect of touching a controller.
 *
 * Most of these only read, or only change the caller's own membership: an
 * attacker holding a stolen session gains nothing from them that the session
 * did not already grant, so a challenge would cost every legitimate user a
 * prompt to buy nothing. The entries where that reasoning does not apply
 * carry their own justification below.
 */
const UNGATED_ROUTES: Array<Route> = [
  // Creating a Workspace has no prior state to tamper with — the caller is the
  // only member of what they just made — and gating it would put a challenge
  // in the middle of onboarding. Listed rather than omitted so that gating it
  // later is a deliberate edit, like every other row here.
  {
    name: 'POST /v1/spaces',
    method: 'post',
    path: () => '/v1/spaces',
    body: { name: nameBuilder() },
  },
  // Like POST /v1/spaces: a brand-new Workspace holding only the caller's own
  // data, created mid-onboarding.
  {
    name: 'POST /v1/spaces/setup',
    method: 'post',
    path: () => '/v1/spaces/setup',
    body: {},
  },
  {
    name: 'GET /v1/spaces/:id',
    method: 'get',
    path: (id) => `/v1/spaces/${id}`,
  },
  {
    name: 'GET /v1/spaces/:id/setup',
    method: 'get',
    path: (id) => `/v1/spaces/${id}/setup`,
  },
  {
    name: 'GET /v1/spaces/entitlements',
    method: 'get',
    path: () => '/v1/spaces/entitlements',
  },
  {
    name: 'GET /v1/spaces/:spaceId/settings',
    method: 'get',
    path: (id) => `/v1/spaces/${id}/settings`,
  },
  {
    name: 'GET /v1/spaces/:spaceId/members',
    method: 'get',
    path: (id) => `/v1/spaces/${id}/members`,
  },
  {
    name: 'GET /v1/spaces/safes',
    method: 'get',
    path: () => '/v1/spaces/safes',
  },
  {
    name: 'GET /v1/spaces/:spaceId/safes',
    method: 'get',
    path: (id) => `/v1/spaces/${id}/safes`,
  },
  {
    name: 'POST /v1/spaces/:spaceId/chains/:chainId/relay',
    method: 'post',
    path: (id) => `/v1/spaces/${id}/chains/1/relay`,
    body: {},
  },
  {
    name: 'GET /v1/spaces/:spaceId/chains/:chainId/security/:safeAddress/recipient/:recipientAddress',
    method: 'get',
    path: (id) =>
      `/v1/spaces/${id}/chains/1/security/${getAddress(faker.finance.ethereumAddress())}/recipient/${getAddress(faker.finance.ethereumAddress())}`,
  },
  {
    name: 'POST /v1/spaces/:spaceId/chains/:chainId/security/:safeAddress/counterparty-analysis',
    method: 'post',
    path: (id) =>
      `/v1/spaces/${id}/chains/1/security/${getAddress(faker.finance.ethereumAddress())}/counterparty-analysis`,
    body: {},
  },
  {
    name: 'GET /v1/spaces/:spaceId/address-book',
    method: 'get',
    path: (id) => `/v1/spaces/${id}/address-book`,
  },
  {
    name: 'GET /v1/spaces/:spaceId/address-book/requests',
    method: 'get',
    path: (id) => `/v1/spaces/${id}/address-book/requests`,
  },
  {
    name: 'PATCH /v1/spaces/:spaceId/members/alias',
    method: 'patch',
    path: (id) => `/v1/spaces/${id}/members/alias`,
    body: { alias: nameBuilder() },
  },
  // Responding to an invitation someone else already sent, and leaving of
  // your own accord, only move the caller in or out of the Workspace. The
  // invite itself is gated, which is where the access decision is made.
  {
    name: 'POST /v1/spaces/:spaceId/members/accept',
    method: 'post',
    path: (id) => `/v1/spaces/${id}/members/accept`,
    body: {},
  },
  {
    name: 'POST /v1/spaces/:spaceId/members/decline',
    method: 'post',
    path: (id) => `/v1/spaces/${id}/members/decline`,
    body: {},
  },
  {
    name: 'DELETE /v1/spaces/:spaceId/members (self-removal)',
    method: 'delete',
    path: (id) => `/v1/spaces/${id}/members`,
  },
  // The one admin action on another user here. It re-sends an invitation a
  // gated `members/invite` call already created: it grants no access, changes
  // no role, and cannot reach anyone who was not already invited. The worst an
  // attacker gets is repeat mail to an address an admin already chose to
  // invite, so the cost of a challenge outweighs it.
  {
    name: 'POST /v1/spaces/:spaceId/members/:userId/invite/renew',
    method: 'post',
    path: (id) => `/v1/spaces/${id}/members/1/invite/renew`,
  },
  // Like proposing a contact, storing a policy configuration request only
  // stores a proposal: nothing takes effect until the Safe owners sign it
  // on-chain. A row must be backed by a transaction an owner signed or, while
  // queued, an owner's delegate proposed, and the per-Space cap bounds how
  // many a stolen session can store.
  {
    name: 'POST /v1/spaces/:spaceId/chains/:chainId/safes/:safeAddress/policies/requests',
    method: 'post',
    path: (id) =>
      `/v1/spaces/${id}/chains/11155111/safes/${getAddress(faker.finance.ethereumAddress())}/policies/requests`,
    body: {},
  },
  // Deleting one only removes a stored proposal no root on-chain or queued transaction can still apply.
  {
    name: 'DELETE /v1/spaces/:spaceId/chains/:chainId/safes/:safeAddress/policies/requests/:root',
    method: 'delete',
    path: (id) =>
      `/v1/spaces/${id}/chains/11155111/safes/${getAddress(faker.finance.ethereumAddress())}/policies/requests/${faker.string.hexadecimal({ length: 64, casing: 'lower' })}`,
  },
  {
    name: 'POST /v1/spaces/:spaceId/address-book/requests (propose contact)',
    method: 'post',
    path: (id) => `/v1/spaces/${id}/address-book/requests`,
    body: {},
  },
  {
    name: 'PUT /v1/spaces/:spaceId/address-book/requests/:requestId/reject',
    method: 'put',
    path: (id) => `/v1/spaces/${id}/address-book/requests/1/reject`,
  },
  // Tags only label existing contacts and change no address, so no step-up.
  {
    name: 'POST /v1/spaces/:spaceId/address-book/tags',
    method: 'post',
    path: (id) => `/v1/spaces/${id}/address-book/tags`,
    body: { name: faker.word.noun() },
  },
  {
    name: 'PUT /v1/spaces/:spaceId/address-book/tags',
    method: 'put',
    path: (id) => `/v1/spaces/${id}/address-book/tags`,
    body: { items: [] },
  },
  {
    name: 'PATCH /v1/spaces/:spaceId/address-book/tags/:tagId',
    method: 'patch',
    path: (id) => `/v1/spaces/${id}/address-book/tags/1`,
    body: { name: faker.word.noun() },
  },
  {
    name: 'DELETE /v1/spaces/:spaceId/address-book/tags/:tagId',
    method: 'delete',
    path: (id) => `/v1/spaces/${id}/address-book/tags/1`,
  },
  // Workspace notes are member-level writes, like address book tags: no step-up.
  {
    name: 'POST /v1/spaces/:spaceId/transactions/:chainId/:safeAddress/propose',
    method: 'post',
    path: (id) =>
      `/v1/spaces/${id}/transactions/${faker.string.numeric()}/${getAddress(faker.finance.ethereumAddress())}/propose`,
    body: proposeTransactionDtoBuilder().build(),
  },
  {
    name: 'DELETE /v1/spaces/:spaceId/transactions/notes/:chainId/:safeTxHash',
    method: 'delete',
    path: (id) =>
      `/v1/spaces/${id}/transactions/notes/${faker.string.numeric()}/${safeTxHashBuilder()}`,
  },
];

describe('Workspace step-up elevation (ElevationGuard)', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let usersRepository: IUsersRepository;
  let spaceId: string;
  let adminUserId: number;

  const defaultConfiguration = configuration();

  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  beforeAll(async () => {
    vi.resetAllMocks();
    testDatabase = await testDbFactory.createTestDatabase(testDatabaseName);

    const testConfiguration = (): typeof defaultConfiguration => ({
      ...defaultConfiguration,
      db: {
        ...defaultConfiguration.db,
        connection: {
          ...defaultConfiguration.db.connection,
          postgres: {
            ...defaultConfiguration.db.connection.postgres,
            database: testDatabaseName,
          },
        },
      },
      auth: {
        ...defaultConfiguration.auth,
        elevationWindowSeconds: ELEVATION_WINDOW_SECONDS,
      },
      features: {
        ...defaultConfiguration.features,
        auth: true,
        users: true,
        // Explicit rather than inherited: with the flag off the guard admits
        // everything, and every assertion below would pass vacuously.
        mfaStepUp: true,
        // Without it the gated plan change below would 404.
        billingService: true,
      },
      billing: {
        ...defaultConfiguration.billing,
        webhook: {
          ...defaultConfiguration.billing.webhook,
          // The app refuses to boot with the flag on and no key.
          publicKey: 'dummy-public-key',
        },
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
    usersRepository = moduleFixture.get<IUsersRepository>(IUsersRepository);
    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);

    adminUserId = await usersRepository.findOrCreateByExtUserIdAndEmail(
      faker.string.uuid(),
      fakeEmailAddress(),
    );

    // Space creation is deliberately ungated, so an elevated token is not
    // required to build the fixture.
    const response = await request(app.getHttpServer())
      .post('/v1/spaces')
      .set('Cookie', [`access_token=${oidcToken(nowSeconds())}`])
      .send({ name: nameBuilder() })
      .expect(201);
    spaceId = response.body.uuid;
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      if (testDatabase) {
        await testDbFactory.destroyTestDatabase(testDatabase);
      }
    }
  });

  const nowSeconds = (): number => Math.floor(Date.now() / 1_000);

  const oidcToken = (mfaVerifiedAt: number | undefined): string =>
    jwtService.sign(
      oidcAuthPayloadDtoBuilder()
        .with('sub', adminUserId.toString())
        .with('mfa_verified_at', mfaVerifiedAt)
        .build(),
    );

  const siweToken = (): string =>
    jwtService.sign(
      siweAuthPayloadDtoBuilder().with('sub', adminUserId.toString()).build(),
    );

  const send = (
    route: Route,
    accessToken: string,
  ): request.Test | Promise<request.Response> => {
    const test = request(app.getHttpServer())
      [route.method](route.path(spaceId))
      .set('Cookie', [`access_token=${accessToken}`]);

    return route.body ? test.send(route.body) : test;
  };

  const isElevationRejection = (response: request.Response): boolean =>
    response.status === 403 &&
    response.body?.message === ELEVATION_REQUIRED_ERROR;

  describe.each(GATED_ROUTES)('$name', (route) => {
    it('should reject an OIDC session that never presented a second factor', async () => {
      const response = await send(route, oidcToken(undefined));

      expect(response.status).toBe(403);
      expect(response.body.message).toBe(ELEVATION_REQUIRED_ERROR);
    });

    it('should reject an OIDC session whose elevation window has expired', async () => {
      const response = await send(
        route,
        oidcToken(nowSeconds() - ELEVATION_WINDOW_SECONDS - 1),
      );

      expect(response.status).toBe(403);
      expect(response.body.message).toBe(ELEVATION_REQUIRED_ERROR);
    });

    it('should not reject an OIDC session with a fresh second factor', async () => {
      const response = await send(route, oidcToken(nowSeconds()));

      expect(isElevationRejection(response)).toBe(false);
    });

    it('should not reject a SIWE session, which is exempt until M3', async () => {
      const response = await send(route, siweToken());

      expect(isElevationRejection(response)).toBe(false);
    });

    it('should still require authentication', async () => {
      const response = await request(app.getHttpServer())[route.method](
        route.path(spaceId),
      );

      expect(response.status).toBe(403);
      expect(response.body.message).not.toBe(ELEVATION_REQUIRED_ERROR);
    });
  });

  describe.each(UNGATED_ROUTES)('$name', (route) => {
    it('should not require elevation', async () => {
      const response = await send(route, oidcToken(undefined));

      expect(isElevationRejection(response)).toBe(false);
    });
  });
});
