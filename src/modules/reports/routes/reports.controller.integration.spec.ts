// SPDX-License-Identifier: FSL-1.1-MIT
import { randomUUID, type UUID } from 'node:crypto';
import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import type postgres from 'postgres';
import request from 'supertest';
import { TestDbFactory } from '#/__tests__/db.factory';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import configuration from '#/config/entities/__tests__/configuration';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import { oidcAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { ACTIVE_SUBSCRIPTION_STATUSES } from '#/modules/entitlements/domain/entitlements.constants';
import { ISubscriptionsRepository } from '#/modules/entitlements/domain/subscriptions.repository.interface';
import {
  fetchedMonthEndSafeBuilder,
  monthEndHoldingBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  type FetchedMonthEndSafe,
  MonthEndBalanceSource,
  MonthEndBalanceState,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  getPeriodEndBefore,
  getPreviousPeriodEnd,
  toPeriod,
} from '#/modules/month-end-balances/domain/helpers/period-end.helpers';
import { IMonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository.interface';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import {
  subtractDecimalStrings,
  sumDecimalStrings,
} from '#/modules/portfolio/domain/portfolio-totals';
import { NOW_PERIOD } from '#/modules/reports/domain/entities/report-period.entity';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import { DEFAULT_SPACE_CURRENCY } from '#/modules/spaces/domain/entities/space-settings.entity';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import { fakeEmailAddress } from '#/validation/entities/schemas/__tests__/email-address.builder';

const RATE_LIMIT_MAX = 10;

describe('ReportsController', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let usersRepository: IUsersRepository;
  let spacesRepository: ISpacesRepository;
  let subscriptionsRepository: ISubscriptionsRepository;
  let monthEndBalancesRepository: IMonthEndBalancesRepository;

  const defaultConfiguration = configuration();
  const chainId = faker.string.numeric({ length: { min: 1, max: 6 } });
  const SUMMARY_KEYS = [
    'period',
    'periodEnd',
    'state',
    'fiatCode',
    'total',
    'safeCount',
    'capturedAt',
    'closedAt',
    'previousPeriod',
    'change',
  ];
  const TOTALS_KEYS = SUMMARY_KEYS.filter(
    (key) => key !== 'previousPeriod' && key !== 'change',
  );
  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  beforeAll(async () => {
    testDatabase = await testDbFactory.createTestDatabase(testDatabaseName);
    const moduleFixture = await createTestModule({
      config: (): typeof defaultConfiguration => ({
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
        features: {
          ...defaultConfiguration.features,
          auth: true,
          users: true,
          // No Zerion: a live fetch of a Workspace without Safes needs no
          // network.
          zerion: false,
          workspaceReports: true,
        },
        reports: {
          ...defaultConfiguration.reports,
          rateLimit: { max: RATE_LIMIT_MAX, windowSeconds: 60 },
        },
      }),
      overridePostgresV2: false,
      modules: [
        {
          originalModule: NotificationsRepositoryV2Module,
          testModule: TestNotificationsRepositoryV2Module,
        },
      ],
    });
    jwtService = moduleFixture.get(IJwtService);
    usersRepository = moduleFixture.get(IUsersRepository);
    spacesRepository = moduleFixture.get(ISpacesRepository);
    subscriptionsRepository = moduleFixture.get(ISubscriptionsRepository);
    monthEndBalancesRepository = moduleFixture.get(IMonthEndBalancesRepository);
    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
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

  async function createUserToken(): Promise<string> {
    const userId = await usersRepository.findOrCreateByExtUserIdAndEmail(
      faker.string.uuid(),
      fakeEmailAddress(),
    );
    return jwtService.sign(
      oidcAuthPayloadDtoBuilder()
        .with('sub', userId.toString())
        .with('mfa_verified_at', Math.floor(Date.now() / 1_000))
        .build(),
    );
  }

  async function createSpace(
    token: string,
  ): Promise<{ uuid: UUID; id: Space['id'] }> {
    const response = await request(app.getHttpServer())
      .post('/v1/spaces')
      .set('Cookie', [`access_token=${token}`])
      .send({ name: nameBuilder() })
      .expect(201);
    const uuid: UUID = response.body.uuid;
    return { uuid, id: await spacesRepository.findIdByUuid(uuid) };
  }

  async function subscribe(spaceId: Space['id']): Promise<void> {
    await subscriptionsRepository.upsertSubscription({
      spaceId,
      upstreamSubscriptionId: faker.string.uuid(),
      values: {
        status: faker.helpers.arrayElement(ACTIVE_SUBSCRIPTION_STATUSES),
        planId: faker.string.uuid(),
        planName: nameBuilder(),
        planCode: faker.string.alphanumeric(8),
        currentPeriodStart: null,
        currentPeriodEnd: null,
        lastEventAt: null,
      },
    });
  }

  function safeWorth(total: string): FetchedMonthEndSafe {
    const safe = fetchedMonthEndSafeBuilder().with('chainId', chainId).build();
    return {
      ...safe,
      total,
      holdings: [
        monthEndHoldingBuilder()
          .with('chainId', chainId)
          .with('value', total)
          .build(),
      ],
    };
  }

  async function storeCompleteRow(args: {
    spaceId: Space['id'];
    periodEnd: string;
    safes: Array<FetchedMonthEndSafe>;
  }): Promise<void> {
    await monthEndBalancesRepository.createInProgress({
      spaceId: args.spaceId,
      periodEnd: args.periodEnd,
      fiatCode: DEFAULT_SPACE_CURRENCY,
      source: MonthEndBalanceSource.Zerion,
      capturedAt: faker.date.recent(),
      safes: args.safes.map(({ chainId, address, name }) => ({
        chainId,
        address,
        name,
      })),
    });
    const row = await monthEndBalancesRepository.findBySpaceIdAndPeriod({
      spaceId: args.spaceId,
      periodEnd: args.periodEnd,
    });
    if (!row) {
      throw new Error(`No row stored for ${args.periodEnd}`);
    }
    await monthEndBalancesRepository.advanceInProgress({
      id: row.id,
      advance: () => ({
        state: MonthEndBalanceState.Complete,
        closedAt: new Date(),
        payload: {
          total: sumDecimalStrings(args.safes.map(({ total }) => total)),
          safeCount: args.safes.length,
          safes: args.safes,
        },
      }),
    });
  }

  function get(path: string, token: string): request.Test {
    return request(app.getHttpServer())
      .get(path)
      .set('Cookie', [`access_token=${token}`]);
  }

  describe('access', () => {
    it.each(['', '/now', '/now/statement'])(
      'rejects GET /reports%s without an active subscription',
      async (suffix) => {
        const token = await createUserToken();
        const space = await createSpace(token);

        await get(`/v1/spaces/${space.uuid}/reports${suffix}`, token)
          .expect(403)
          .expect({
            code: 'NO_ACTIVE_SUBSCRIPTION',
            message: 'Workspace has no active subscription',
            statusCode: 403,
          });
      },
    );

    it.each(['', '/now', '/now/statement'])(
      'rejects GET /reports%s from a caller who is not a member',
      async (suffix) => {
        const space = await createSpace(await createUserToken());
        await subscribe(space.id);

        await get(
          `/v1/spaces/${space.uuid}/reports${suffix}`,
          await createUserToken(),
        )
          .expect(403)
          .expect(({ body }) => {
            expect(body.message).toBe('User is not a member of this workspace');
            expect(body).not.toHaveProperty('code');
          });
      },
    );

    it('requires authentication', async () => {
      const space = await createSpace(await createUserToken());

      await request(app.getHttpServer())
        .get(`/v1/spaces/${space.uuid}/reports`)
        .expect(403);
    });
  });

  describe('with an active subscription', () => {
    let token: string;
    let space: { uuid: UUID; id: Space['id'] };
    const periodEnd = getPeriodEndBefore(faker.date.past());
    const period = toPeriod(periodEnd);
    const previousPeriodEnd = getPreviousPeriodEnd(periodEnd);
    const previousPeriod = toPeriod(previousPeriodEnd);
    const missingPeriod = toPeriod(getPreviousPeriodEnd(previousPeriodEnd));
    const [previousTotal, total] = faker.helpers.uniqueArray(
      () =>
        faker.number
          .float({ min: 0.01, max: 1_000_000, fractionDigits: 2 })
          .toString(),
      2,
    );
    const change = subtractDecimalStrings(total, previousTotal);
    const previousSafe = safeWorth(previousTotal);
    const safe = {
      ...previousSafe,
      total,
      holdings: [{ ...previousSafe.holdings[0], value: total }],
    };

    beforeAll(async () => {
      token = await createUserToken();
      space = await createSpace(token);
      await subscribe(space.id);
      await storeCompleteRow({
        spaceId: space.id,
        periodEnd: previousPeriodEnd,
        safes: [previousSafe],
      });
      await storeCompleteRow({ spaceId: space.id, periodEnd, safes: [safe] });
    });

    it('lists now and the month ends with their changes', async () => {
      await get(`/v1/spaces/${space.uuid}/reports`, token)
        .expect(200)
        .expect(({ body }) => {
          expect(body.now).toMatchObject({
            period: NOW_PERIOD,
            periodEnd: null,
            state: MonthEndBalanceState.Complete,
            fiatCode: DEFAULT_SPACE_CURRENCY,
            total: '0',
            safeCount: 0,
            previousPeriod: period,
            change: subtractDecimalStrings('0', total),
          });
          expect(body.periods).toMatchObject([
            {
              period,
              periodEnd,
              state: MonthEndBalanceState.Complete,
              total,
              safeCount: 1,
              previousPeriod,
              change,
            },
            { period: previousPeriod, previousPeriod: null, change: null },
          ]);
        });
    });

    it('opens a month end with its breakdown', async () => {
      await get(`/v1/spaces/${space.uuid}/reports/${period}`, token)
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({
            period,
            comparable: true,
            change,
            bySafe: [{ address: safe.address, total, change }],
            byNetwork: [{ chainId, total, change }],
            byAsset: [{ value: total, valueChange: change }],
          });
        });
    });

    it('returns the statement of a month end', async () => {
      await get(`/v1/spaces/${space.uuid}/reports/${period}/statement`, token)
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({
            period,
            fiatCode: DEFAULT_SPACE_CURRENCY,
            safes: [
              {
                address: safe.address,
                status: MonthEndSafeStatus.Fetched,
                holdings: [{ value: total }],
              },
            ],
          });
          expect(body).not.toHaveProperty('change');
        });
    });

    it('returns the live statement', async () => {
      await get(`/v1/spaces/${space.uuid}/reports/now/statement`, token)
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({ period: NOW_PERIOD, safes: [] });
        });
    });

    it('lists only the totals of each period, never its Safes', async () => {
      await get(`/v1/spaces/${space.uuid}/reports`, token)
        .expect(200)
        .expect(({ body }) => {
          expect(Object.keys(body).sort()).toStrictEqual(['now', 'periods']);
          expect(Object.keys(body.now).sort()).toStrictEqual(
            [...SUMMARY_KEYS].sort(),
          );
          for (const period of body.periods) {
            expect(Object.keys(period).sort()).toStrictEqual(
              [...SUMMARY_KEYS].sort(),
            );
          }
        });
    });

    it.each([period, NOW_PERIOD])(
      'opens %s with its breakdown, not its holdings',
      async (reportPeriod) => {
        await get(`/v1/spaces/${space.uuid}/reports/${reportPeriod}`, token)
          .expect(200)
          .expect(({ body }) => {
            expect(Object.keys(body).sort()).toStrictEqual(
              [
                ...SUMMARY_KEYS,
                'comparable',
                'bySafe',
                'byNetwork',
                'byAsset',
              ].sort(),
            );
          });
      },
    );

    it('returns the totals and the Safes in a statement, without changes', async () => {
      await get(`/v1/spaces/${space.uuid}/reports/${period}/statement`, token)
        .expect(200)
        .expect(({ body }) => {
          expect(Object.keys(body).sort()).toStrictEqual(
            [...TOTALS_KEYS, 'safes'].sort(),
          );
        });
    });

    it('returns 404 for a month without a row', async () => {
      await get(
        `/v1/spaces/${space.uuid}/reports/${missingPeriod}`,
        token,
      ).expect(404);
      await get(
        `/v1/spaces/${space.uuid}/reports/${missingPeriod}/statement`,
        token,
      ).expect(404);
    });

    it.each(['2026-13', '2026-1', 'latest', '2026-11-30'])(
      'returns 422 for the malformed period %s',
      async (malformed) => {
        await get(
          `/v1/spaces/${space.uuid}/reports/${malformed}`,
          token,
        ).expect(422);
        await get(
          `/v1/spaces/${space.uuid}/reports/${malformed}/statement`,
          token,
        ).expect(422);
      },
    );
  });

  describe('rate limit', () => {
    it('limits the requests of one user for one Workspace', async () => {
      const token = await createUserToken();
      const [limited, other] = [
        await createSpace(token),
        await createSpace(token),
      ];
      await Promise.all([subscribe(limited.id), subscribe(other.id)]);
      for (let request = 0; request < RATE_LIMIT_MAX; request++) {
        await get(`/v1/spaces/${limited.uuid}/reports`, token).expect(200);
      }

      await get(`/v1/spaces/${limited.uuid}/reports`, token).expect(429);
      await get(`/v1/spaces/${other.uuid}/reports`, token).expect(200);
    });

    it('counts two case variants of one Workspace UUID in one budget', async () => {
      const token = await createUserToken();
      const space = await createSpace(token);
      await subscribe(space.id);
      const variants = [space.uuid.toLowerCase(), space.uuid.toUpperCase()];
      for (let request = 0; request < RATE_LIMIT_MAX; request++) {
        const spaceUuid = variants[request % variants.length];
        await get(`/v1/spaces/${spaceUuid}/reports`, token).expect(200);
      }

      for (const spaceUuid of variants) {
        await get(`/v1/spaces/${spaceUuid}/reports`, token).expect(429);
      }
    });

    it('rejects a path without a Workspace UUID with 400', async () => {
      const token = await createUserToken();

      await get('/v1/spaces/not-a-uuid/reports', token)
        .expect(400)
        .expect(({ body }) => {
          expect(body.message).toBe('Invalid space identifier');
        });
    });
  });
});
