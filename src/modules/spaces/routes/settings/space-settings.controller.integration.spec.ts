// SPDX-License-Identifier: FSL-1.1-MIT
import { randomUUID } from 'node:crypto';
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
import { createSpaceForSigner } from '#/__tests__/util/space-fixtures';
import configuration from '#/config/entities/__tests__/configuration';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { SpaceAuditEventType } from '#/modules/spaces/domain/audit/entities/space-audit-event.entity';
import { DEFAULT_SPACE_CURRENCY } from '#/modules/spaces/domain/entities/space-settings.entity';
import { SpacesCreationRateLimitGuard } from '#/modules/spaces/routes/guards/spaces-creation-rate-limit.guard';

describe('SpaceSettingsController', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let postgresDatabaseService: PostgresDatabaseService;
  let currencies: Array<string>;

  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  beforeAll(async () => {
    testDatabase = await testDbFactory.createTestDatabase(testDatabaseName);
    const defaultConfiguration = configuration();
    currencies = defaultConfiguration.balances.providers.zerion.currencies;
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
        },
      }),
      overridePostgresV2: false,
      cacheKeyPrefix: testDatabaseName,
      guards: [
        {
          originalGuard: SpacesCreationRateLimitGuard,
          testGuard: { canActivate: (): true => true },
        },
      ],
      modules: [
        {
          originalModule: NotificationsRepositoryV2Module,
          testModule: TestNotificationsRepositoryV2Module,
        },
      ],
    });
    jwtService = moduleFixture.get(IJwtService);
    postgresDatabaseService = moduleFixture.get(PostgresDatabaseService);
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

  function createSpace(): ReturnType<typeof createSpaceForSigner> {
    return createSpaceForSigner({ app, jwtService, postgresDatabaseService });
  }

  async function createActiveMember(args: {
    spaceUuid: string;
    adminAccessToken: string;
  }): Promise<string> {
    const name = nameBuilder();
    const member = siweAuthPayloadDtoBuilder().build();
    const invite = await request(app.getHttpServer())
      .post(`/v1/spaces/${args.spaceUuid}/members/invite`)
      .set('Cookie', [`access_token=${args.adminAccessToken}`])
      .send({
        users: [{ role: 'MEMBER', name, address: member.signer_address }],
      })
      .expect(201);
    const accessToken = jwtService.sign(
      siweAuthPayloadDtoBuilder()
        .with('sub', invite.body[0].userId.toString())
        .build(),
    );
    await request(app.getHttpServer())
      .post(`/v1/spaces/${args.spaceUuid}/members/accept`)
      .set('Cookie', [`access_token=${accessToken}`])
      .send({ name })
      .expect(201);
    return accessToken;
  }

  function otherCurrency(): string {
    return faker.helpers.arrayElement(
      currencies.filter((code) => code !== DEFAULT_SPACE_CURRENCY),
    );
  }

  it('lets an admin change the currency and records it in the audit log', async () => {
    const { accessToken, spaceUuid } = await createSpace();
    const currency = otherCurrency();

    await request(app.getHttpServer())
      .patch(`/v1/spaces/${spaceUuid}/settings`)
      .set('Cookie', [`access_token=${accessToken}`])
      .send({ currency: currency.toLowerCase() })
      .expect(200)
      .expect({ currency });

    await request(app.getHttpServer())
      .get(`/v1/spaces/${spaceUuid}/audit-log`)
      .query({ event_type: SpaceAuditEventType.SPACE_UPDATED })
      .set('Cookie', [`access_token=${accessToken}`])
      .expect(200)
      .expect(({ body }) => {
        expect(body.results).toHaveLength(1);
        expect(body.results[0].payload).toEqual({
          old: { currency: DEFAULT_SPACE_CURRENCY },
          new: { currency },
        });
      });
  });

  it('shows the settings to a member, who cannot change them', async () => {
    const admin = await createSpace();
    const memberAccessToken = await createActiveMember({
      spaceUuid: admin.spaceUuid,
      adminAccessToken: admin.accessToken,
    });

    await request(app.getHttpServer())
      .get(`/v1/spaces/${admin.spaceUuid}/settings`)
      .set('Cookie', [`access_token=${memberAccessToken}`])
      .expect(200)
      .expect({ currency: DEFAULT_SPACE_CURRENCY });
    await request(app.getHttpServer())
      .patch(`/v1/spaces/${admin.spaceUuid}/settings`)
      .set('Cookie', [`access_token=${memberAccessToken}`])
      .send({ currency: otherCurrency() })
      .expect(403)
      .expect(({ body }) => {
        expect(body.message).toBe('User is not an admin of this workspace');
      });
  });

  it('hides the settings from a caller who is not a member', async () => {
    const { spaceUuid } = await createSpace();
    const outsider = await createSpace();

    await request(app.getHttpServer())
      .get(`/v1/spaces/${spaceUuid}/settings`)
      .set('Cookie', [`access_token=${outsider.accessToken}`])
      .expect(403)
      .expect(({ body }) => {
        expect(body.message).toBe('User is not a member of this workspace');
      });
  });

  it('rejects a currency that is not supported with 422', async () => {
    const { accessToken, spaceUuid } = await createSpace();

    await request(app.getHttpServer())
      .patch(`/v1/spaces/${spaceUuid}/settings`)
      .set('Cookie', [`access_token=${accessToken}`])
      .send({
        currency: faker.helpers.arrayElement(
          faker.definitions.finance.currency
            .map(({ code }) => code)
            .filter((code) => !currencies.includes(code)),
        ),
      })
      .expect(422);
  });
});
