// SPDX-License-Identifier: FSL-1.1-MIT

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import type postgres from 'postgres';
import request from 'supertest';
import { type Address, getAddress } from 'viem';
import { TestDbFactory } from '#/__tests__/db.factory';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import configuration from '#/config/entities/__tests__/configuration';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { SpaceAuditEventType } from '#/modules/spaces/domain/audit/entities/space-audit-event.entity';
import type { AddressBookRequestItemDto } from '#/modules/spaces/routes/address-books/entities/address-book-request.dto.entity';
import type { SpaceAddressBookItemDto } from '#/modules/spaces/routes/address-books/entities/space-address-book.dto.entity';
import { SpacesCreationRateLimitGuard } from '#/modules/spaces/routes/guards/spaces-creation-rate-limit.guard';

const LOCK_WAIT_POLL_INTERVAL_MS = 20;
const LOCK_WAIT_TIMEOUT_MS = 10_000;

describe('AddressBookRequestsController', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;

  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  beforeAll(async () => {
    testDatabase = await testDbFactory.createTestDatabase(testDatabaseName);

    const defaultConfiguration = configuration();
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
      features: {
        ...defaultConfiguration.features,
        auth: true,
        users: true,
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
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

    jwtService = moduleFixture.get<IJwtService>(IJwtService);
    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterAll(async () => {
    await app?.close();
    await testDbFactory.destroyTestDatabase(testDatabase);
  });

  describe('PUT /spaces/:spaceId/address-book/requests/:id/approve', () => {
    it('approves only one of two concurrent requests for the same new address and leaves the other pending', async () => {
      const { spaceId, accessToken } = await createSpace();
      const address = getAddress(faker.finance.ethereumAddress());
      const requests = await Promise.all(
        [0, 1].map(async () => {
          const { memberAccessToken } = await createActiveMember({
            spaceId,
            adminAccessToken: accessToken,
          });
          return await createRequest({
            spaceId,
            memberAccessToken,
            address,
          });
        }),
      );

      const responses = await approveConcurrently({
        spaceId,
        accessToken,
        requestIds: requests.map(({ id }) => id),
      });

      expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
      const winnerIndex = responses.findIndex(({ status }) => status === 200);
      const loserIndex = responses.findIndex(({ status }) => status === 409);
      const winner = requests[winnerIndex];
      const loser = requests[loserIndex];
      expect(responses[loserIndex].body).toEqual({
        statusCode: 409,
        message:
          'A contact with this address was added while this request was being approved. The request is still pending: review it again.',
        error: 'Conflict',
      });
      await expectContacts({
        spaceId,
        accessToken,
        address,
        name: winner.name,
      });
      await expectPendingRequests({ spaceId, accessToken, ids: [loser.id] });
      await expectUpsertedEventCount({ spaceId, accessToken, count: 1 });

      await approve({ spaceId, accessToken, requestId: loser.id }).expect(200);

      await expectContacts({ spaceId, accessToken, address, name: loser.name });
      await expectPendingRequests({ spaceId, accessToken, ids: [] });
      await expectUpsertedEventCount({ spaceId, accessToken, count: 2 });
    });
  });

  /**
   * Holds a SHARE lock on the contacts table until both approvals wait on it,
   * so each has looked for the address before either inserts it.
   */
  const approveConcurrently = async (args: {
    spaceId: string;
    accessToken: string;
    requestIds: Array<number>;
  }): Promise<Array<request.Response>> => {
    const { approvals } = await testDatabase.begin(async (transaction) => {
      await transaction`LOCK TABLE space_address_book_items IN SHARE MODE`;
      const sent = Promise.all(
        args.requestIds.map((requestId) => approve({ ...args, requestId })),
      );
      await waitForContactInsertsBlocked(args.requestIds.length);
      // Wrapped, so the transaction commits without waiting for the approvals
      return { approvals: sent };
    });
    return await approvals;
  };

  const waitForContactInsertsBlocked = async (count: number): Promise<void> => {
    const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const [{ waiting }] = await testDatabase<Array<{ waiting: number }>>`
        SELECT count(*)::int AS waiting
        FROM pg_locks
        WHERE relation = 'space_address_book_items'::regclass
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND NOT granted`;
      if (waiting >= count) {
        return;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, LOCK_WAIT_POLL_INTERVAL_MS),
      );
    }
    throw new Error(`Fewer than ${count} contact inserts waited on the lock`);
  };

  const approve = (args: {
    spaceId: string;
    accessToken: string;
    requestId: number;
  }): request.Test =>
    request(app.getHttpServer())
      .put(
        `/v1/spaces/${args.spaceId}/address-book/requests/${args.requestId}/approve`,
      )
      .set('Cookie', [`access_token=${args.accessToken}`]);

  const expectContacts = async (args: {
    spaceId: string;
    accessToken: string;
    address: Address;
    name: string;
  }): Promise<void> => {
    const { body } = await request(app.getHttpServer())
      .get(`/v1/spaces/${args.spaceId}/address-book`)
      .set('Cookie', [`access_token=${args.accessToken}`])
      .expect(200);
    expect(
      body.data.map(({ address, name }: SpaceAddressBookItemDto) => ({
        address,
        name,
      })),
    ).toEqual([{ address: args.address, name: args.name }]);
  };

  const expectPendingRequests = async (args: {
    spaceId: string;
    accessToken: string;
    ids: Array<number>;
  }): Promise<void> => {
    const { body } = await request(app.getHttpServer())
      .get(`/v1/spaces/${args.spaceId}/address-book/requests`)
      .set('Cookie', [`access_token=${args.accessToken}`])
      .expect(200);
    expect(
      body.data.map(({ id, status }: AddressBookRequestItemDto) => ({
        id,
        status,
      })),
    ).toEqual(args.ids.map((id) => ({ id, status: 'PENDING' })));
  };

  const expectUpsertedEventCount = async (args: {
    spaceId: string;
    accessToken: string;
    count: number;
  }): Promise<void> => {
    const { body } = await request(app.getHttpServer())
      .get(`/v1/spaces/${args.spaceId}/audit-log`)
      .query({ event_type: SpaceAuditEventType.ADDRESS_BOOK_UPSERTED })
      .set('Cookie', [`access_token=${args.accessToken}`])
      .expect(200);
    expect(body.results).toHaveLength(args.count);
  };

  const createRequest = async (args: {
    spaceId: string;
    memberAccessToken: string;
    address: Address;
  }): Promise<AddressBookRequestItemDto> => {
    const { body } = await request(app.getHttpServer())
      .post(`/v1/spaces/${args.spaceId}/address-book/requests`)
      .set('Cookie', [`access_token=${args.memberAccessToken}`])
      .send({
        name: nameBuilder(),
        address: args.address,
        chainIds: [faker.string.numeric()],
      })
      .expect(201);
    return body;
  };

  const createSpace = async (): Promise<{
    spaceId: string;
    accessToken: string;
  }> => {
    const authPayloadDto = siweAuthPayloadDtoBuilder().build();
    const walletToken = jwtService.sign(authPayloadDto);
    const { body: user } = await request(app.getHttpServer())
      .post('/v1/users/wallet')
      .set('Cookie', [`access_token=${walletToken}`])
      .expect(201);
    // Sign as the user that was just created, so `sub` matches the database.
    const accessToken = jwtService.sign({
      ...authPayloadDto,
      sub: user.id.toString(),
    });
    const { body: space } = await request(app.getHttpServer())
      .post('/v1/spaces')
      .set('Cookie', [`access_token=${accessToken}`])
      .send({ name: nameBuilder() })
      .expect(201);
    return { spaceId: space.uuid, accessToken };
  };

  const createActiveMember = async (args: {
    spaceId: string;
    adminAccessToken: string;
  }): Promise<{ memberAccessToken: string }> => {
    const memberName = nameBuilder();
    const memberAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
    const { body: invites } = await request(app.getHttpServer())
      .post(`/v1/spaces/${args.spaceId}/members/invite`)
      .set('Cookie', [`access_token=${args.adminAccessToken}`])
      .send({
        users: [
          {
            role: 'MEMBER',
            name: memberName,
            address: memberAuthPayloadDto.signer_address,
          },
        ],
      })
      .expect(201);
    // Sign as the invited user, so `sub` matches the database.
    const memberAccessToken = jwtService.sign({
      ...memberAuthPayloadDto,
      sub: invites[0].userId.toString(),
    });
    await request(app.getHttpServer())
      .post(`/v1/spaces/${args.spaceId}/members/accept`)
      .set('Cookie', [`access_token=${memberAccessToken}`])
      .send({ name: memberName })
      .expect(201);
    return { memberAccessToken };
  };
});
