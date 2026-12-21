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
import configuration, {
  accountMutationOrigin,
} from '#/config/entities/__tests__/configuration';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import {
  oidcAuthPayloadDtoBuilder,
  siweAuthPayloadDtoBuilder,
} from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { SpacesCreationRateLimitGuard } from '#/modules/spaces/routes/guards/spaces-creation-rate-limit.guard';
import { Member } from '#/modules/users/datasources/entities/member.entity.db';

type SessionKind = {
  name: string;
  sign: (userId: number) => string;
};

type Relation = {
  name: string;
  userId: () => number;
};

describe('SpacesController GET /v1/spaces/:id access', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let postgresDatabaseService: PostgresDatabaseService;

  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  let spaceUuid: string;
  const userIds = {
    admin: 0,
    member: 0,
    invitee: 0,
    expiredInvitee: 0,
    declined: 0,
    outsider: 0,
  };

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

    await createSpaceWithEveryRelation();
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

  const siweToken = (userId: number): string =>
    jwtService.sign(
      siweAuthPayloadDtoBuilder().with('sub', userId.toString()).build(),
    );

  async function createUser(): Promise<number> {
    const response = await request(app.getHttpServer())
      .post('/v1/users/wallet')
      .set('Origin', accountMutationOrigin)
      .set('Cookie', [
        `access_token=${jwtService.sign(siweAuthPayloadDtoBuilder().build())}`,
      ])
      .expect(201);
    return response.body.id;
  }

  async function invite(): Promise<number> {
    const response = await request(app.getHttpServer())
      .post(`/v1/spaces/${spaceUuid}/members/invite`)
      .set('Cookie', [`access_token=${siweToken(userIds.admin)}`])
      .send({
        users: [
          {
            role: 'MEMBER',
            name: nameBuilder(),
            address: siweAuthPayloadDtoBuilder().build().signer_address,
          },
        ],
      })
      .expect(201);
    return response.body[0].userId;
  }

  async function answerInvite(
    userId: number,
    answer: 'accept' | 'decline',
  ): Promise<void> {
    await request(app.getHttpServer())
      .post(`/v1/spaces/${spaceUuid}/members/${answer}`)
      .set('Cookie', [`access_token=${siweToken(userId)}`])
      .send({ name: nameBuilder() })
      .expect(201);
  }

  async function expireInvite(userId: number): Promise<void> {
    const members = await postgresDatabaseService.getRepository(Member);
    await members.update(
      { user: { id: userId } },
      { inviteExpiresAt: faker.date.past() },
    );
  }

  async function createSpaceWithEveryRelation(): Promise<void> {
    userIds.admin = await createUser();
    const space = await request(app.getHttpServer())
      .post('/v1/spaces')
      .set('Cookie', [`access_token=${siweToken(userIds.admin)}`])
      .send({ name: nameBuilder() })
      .expect(201);
    spaceUuid = space.body.uuid;

    userIds.member = await invite();
    await answerInvite(userIds.member, 'accept');
    userIds.invitee = await invite();
    userIds.expiredInvitee = await invite();
    await expireInvite(userIds.expiredInvitee);
    userIds.declined = await invite();
    await answerInvite(userIds.declined, 'decline');
    userIds.outsider = await createUser();
  }

  const sessionKinds: Array<SessionKind> = [
    { name: 'SIWE', sign: siweToken },
    {
      name: 'OIDC with a fresh second factor',
      sign: (userId) =>
        jwtService.sign(
          oidcAuthPayloadDtoBuilder().with('sub', userId.toString()).build(),
        ),
    },
    {
      name: 'OIDC without a second factor',
      sign: (userId) =>
        jwtService.sign(
          oidcAuthPayloadDtoBuilder()
            .with('sub', userId.toString())
            .with('mfa_verified_at', undefined)
            .build(),
        ),
    },
  ];

  const getSpace = (uuid: string, accessToken: string): request.Test =>
    request(app.getHttpServer())
      .get(`/v1/spaces/${uuid}`)
      .set('Cookie', [`access_token=${accessToken}`]);

  describe.each(sessionKinds)('with a $name session', ({ sign }) => {
    it.each<Relation>([
      { name: 'the admin', userId: () => userIds.admin },
      { name: 'an active member', userId: () => userIds.member },
    ])('shows the Workspace to $name', async ({ userId }) => {
      const response = await getSpace(spaceUuid, sign(userId())).expect(200);

      expect(response.body.uuid).toBe(spaceUuid);
      expect(
        response.body.members.map(
          (member: { user: { id: number } }) => member.user.id,
        ),
      ).toEqual(
        expect.arrayContaining([
          userIds.admin,
          userIds.member,
          userIds.invitee,
        ]),
      );
    });

    it('shows the Workspace to a live invitee, with only their own membership', async () => {
      const response = await getSpace(spaceUuid, sign(userIds.invitee)).expect(
        200,
      );

      expect(response.body.uuid).toBe(spaceUuid);
      expect(response.body.members).toEqual([
        expect.objectContaining({
          status: 'INVITED',
          user: expect.objectContaining({ id: userIds.invitee }),
        }),
      ]);
    });

    it.each<Relation>([
      {
        name: 'an invitee whose invite expired',
        userId: () => userIds.expiredInvitee,
      },
      { name: 'a member who declined', userId: () => userIds.declined },
      { name: 'an unrelated user', userId: () => userIds.outsider },
    ])(
      'rejects $name exactly like an unknown Workspace',
      async ({ userId }) => {
        const accessToken = sign(userId());

        const denied = await getSpace(spaceUuid, accessToken).expect(403);
        const unknown = await getSpace(faker.string.uuid(), accessToken).expect(
          403,
        );

        expect(denied.body).toEqual({
          statusCode: 403,
          message: 'User is not a member of this workspace',
        });
        expect(unknown.body).toEqual(denied.body);
      },
    );
  });
});
