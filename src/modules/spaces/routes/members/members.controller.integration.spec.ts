// SPDX-License-Identifier: FSL-1.1-MIT
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import { HttpStatus, type INestApplication } from '@nestjs/common';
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
import { CacheRouter } from '#/datasources/cache/cache.router';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { DB_MAX_SAFE_INTEGER } from '#/domain/common/constants';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { SpacesCreationRateLimitGuard } from '#/modules/spaces/routes/guards/spaces-creation-rate-limit.guard';
import {
  emailInviteUserDtoBuilder,
  walletInviteUserDtoBuilder,
} from '#/modules/spaces/routes/members/entities/__tests__/invite-user.dto.builder';
import type { InviteUserInput } from '#/modules/users/domain/entities/invite-user.entity';

const INVITE_RATE_LIMIT_MAX = 2;
const MAX_EMAILS_PER_WORKSPACE = 1;
const EMAIL_LIMIT_MESSAGE =
  'This workspace has reached its limit of invitation emails. Try again later.';

describe('MembersController invitation limits', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let postgresDatabaseService: PostgresDatabaseService;
  let cacheService: ICacheService;

  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  beforeAll(async () => {
    testDatabase = await testDbFactory.createTestDatabase(testDatabaseName);
    const defaultConfiguration = configuration();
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
        spaces: {
          ...defaultConfiguration.spaces,
          invite: {
            ...defaultConfiguration.spaces.invite,
            emails: {
              ...defaultConfiguration.spaces.invite.emails,
              maxPerWorkspace: MAX_EMAILS_PER_WORKSPACE,
            },
          },
          rateLimit: {
            ...defaultConfiguration.spaces.rateLimit,
            invites: {
              max: INVITE_RATE_LIMIT_MAX,
              windowSeconds: faker.number.int({ min: 60, max: 600 }),
            },
          },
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
    cacheService = moduleFixture.get(CacheService);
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

  function invite(args: {
    spaceUuid: string;
    accessToken: string;
    users: Array<InviteUserInput>;
  }): request.Test {
    return request(app.getHttpServer())
      .post(`/v1/spaces/${args.spaceUuid}/members/invite`)
      .set('Cookie', [`access_token=${args.accessToken}`])
      .send({ users: args.users });
  }

  async function memberCount(args: {
    spaceUuid: string;
    accessToken: string;
  }): Promise<number> {
    const response = await request(app.getHttpServer())
      .get(`/v1/spaces/${args.spaceUuid}/members`)
      .set('Cookie', [`access_token=${args.accessToken}`])
      .expect(HttpStatus.OK);
    return response.body.members.length;
  }

  it('invites an invitee listed twice once', async () => {
    const { accessToken, spaceUuid } = await createSpace();
    const walletInvite = walletInviteUserDtoBuilder().build();

    const response = await invite({
      spaceUuid,
      accessToken,
      users: [walletInvite, { ...walletInvite, name: nameBuilder() }],
    }).expect(HttpStatus.CREATED);

    expect(response.body).toHaveLength(1);
    await expect(memberCount({ spaceUuid, accessToken })).resolves.toBe(2);
  });

  it('limits invite requests per user', async () => {
    const { accessToken, spaceUuid } = await createSpace();

    for (let i = 0; i < INVITE_RATE_LIMIT_MAX; i++) {
      await invite({
        spaceUuid,
        accessToken,
        users: [walletInviteUserDtoBuilder().build()],
      }).expect(HttpStatus.CREATED);
    }

    await invite({
      spaceUuid,
      accessToken,
      users: [walletInviteUserDtoBuilder().build()],
    }).expect(HttpStatus.TOO_MANY_REQUESTS);
  });

  it('limits invite renewal requests per user', async () => {
    const { accessToken, spaceUuid } = await createSpace();
    const renew = (): request.Test =>
      request(app.getHttpServer())
        .post(
          `/v1/spaces/${spaceUuid}/members/${faker.number.int({ min: 1_000_000, max: DB_MAX_SAFE_INTEGER })}/invite/renew`,
        )
        .set('Cookie', [`access_token=${accessToken}`]);

    for (let i = 0; i < INVITE_RATE_LIMIT_MAX; i++) {
      await renew().expect(HttpStatus.NOT_FOUND);
    }

    await renew().expect(HttpStatus.TOO_MANY_REQUESTS);
  });

  it('refuses email invites over the Workspace invitation email limit and invites no one', async () => {
    const { accessToken, spaceUuid } = await createSpace();

    await invite({
      spaceUuid,
      accessToken,
      users: Array.from({ length: MAX_EMAILS_PER_WORKSPACE + 1 }, () =>
        emailInviteUserDtoBuilder().build(),
      ),
    })
      .expect(HttpStatus.TOO_MANY_REQUESTS)
      .expect(({ body }) => expect(body.message).toBe(EMAIL_LIMIT_MESSAGE));

    await expect(memberCount({ spaceUuid, accessToken })).resolves.toBe(1);
  });

  it('refuses to renew an email invite once the Workspace reached its invitation email limit', async () => {
    const { accessToken, spaceUuid, spaceId } = await createSpace();
    const invitation = await invite({
      spaceUuid,
      accessToken,
      users: [emailInviteUserDtoBuilder().build()],
    }).expect(HttpStatus.CREATED);
    await cacheService.setCounter(
      CacheRouter.getSpaceInviteEmailsRateLimitCacheKey(spaceId),
      MAX_EMAILS_PER_WORKSPACE,
      faker.number.int({ min: 60, max: 600 }),
    );

    await request(app.getHttpServer())
      .post(
        `/v1/spaces/${spaceUuid}/members/${invitation.body[0].userId}/invite/renew`,
      )
      .set('Cookie', [`access_token=${accessToken}`])
      .expect(HttpStatus.TOO_MANY_REQUESTS)
      .expect(({ body }) => expect(body.message).toBe(EMAIL_LIMIT_MESSAGE));
  });
});
