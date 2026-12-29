// SPDX-License-Identifier: FSL-1.1-MIT

import type { UUID } from 'node:crypto';
import { faker } from '@faker-js/faker';
import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { DataSource, type EntityManager, In } from 'typeorm';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { redisClientFactory } from '#/__tests__/redis-client.factory';
import { waitUntilBlockedBy } from '#/__tests__/util/wait-until-blocked-by';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import type { RedisClientType } from '#/datasources/cache/cache.module';
import { CacheRouter } from '#/datasources/cache/cache.router';
import { RedisCacheService } from '#/datasources/cache/redis.cache.service';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import type { IPushNotificationsApi } from '#/domain/interfaces/push-notifications-api.interface';
import { type ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { notificationDeviceBuilder } from '#/modules/notifications/datasources/entities/__tests__/notification-devices.entity.db.builder';
import { NotificationDevice } from '#/modules/notifications/datasources/entities/notification-devices.entity.db';
import { NotificationSubscription } from '#/modules/notifications/datasources/entities/notification-subscription.entity.db';
import { NotificationSubscriptionNotificationType } from '#/modules/notifications/datasources/entities/notification-subscription-notification-type.entity.db';
import { NotificationType } from '#/modules/notifications/datasources/entities/notification-type.entity.db';
import { deleteAllSubscriptionsDtoBuilder } from '#/modules/notifications/domain/v2/entities/__tests__/delete-all-subscriptions.dto.builder';
import type { ChainSafeAddress } from '#/modules/notifications/domain/v2/entities/chain-safe-address.entity';
import { NotificationType as NotificationTypeEnum } from '#/modules/notifications/domain/v2/entities/notification.entity';
import type { UpsertSubscriptionsDto } from '#/modules/notifications/domain/v2/entities/upsert-subscriptions.dto.entity';
import { NotificationsRepositoryV2 } from '#/modules/notifications/domain/v2/notifications.repository';
import type { INotificationsRepositoryV2 } from '#/modules/notifications/domain/v2/notifications.repository.interface';
import { upsertSubscriptionsDtoBuilder } from '#/modules/notifications/routes/v2/entities/__tests__/upsert-subscriptions.dto.builder';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

describe('NotificationsRepositoryV2', () => {
  const mockLoggingService = {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  } as MockedObject<ILoggingService>;
  const mockPushNotificationsApi: IPushNotificationsApi = {
    enqueueNotification: vi.fn(),
  };
  const mockConfigService = {
    getOrThrow: vi.fn().mockImplementation((key: string) => {
      if (key === 'db.migrator.numberOfRetries') {
        return config.db.migrator.numberOfRetries;
      }
      if (key === 'db.migrator.retryAfterMs') {
        return config.db.migrator.retryAfterMs;
      }
      if (key === 'db.orm.cache.socket.host') {
        return config.redis.host;
      }
      if (key === 'db.orm.cache.socket.port') {
        return config.redis.port;
      }
      if (key.startsWith('expirationTimeInSeconds.')) {
        return 60;
      }
      if (key === 'pushNotifications.clearSubscribersGiveUpAfterMilliseconds') {
        return 60_000;
      }
      if (key === 'pushNotifications.clearSubscribersWaitMilliseconds') {
        return 200;
      }
      if (key === 'pushNotifications.clearSubscribersRetryDelayMilliseconds') {
        return 1;
      }
      if (key === 'pushNotifications.getSubscribersBySafeTtlMilliseconds') {
        return faker.number.int({
          min: 10000,
          max: 70000,
        });
      }
    }),
  } as MockedObject<ConfigService>;
  // The same Redis as TypeORM's query cache
  let redisClient: RedisClientType;
  let cacheService: RedisCacheService;
  const config = configuration();
  const testDatabaseName = faker.string.alpha({ length: 10, casing: 'lower' });
  const QUERY_CACHE_DURATION = mockConfigService.getOrThrow(
    'pushNotifications.getSubscribersBySafeTtlMilliseconds',
  );
  const dataSource = new DataSource({
    ...postgresConfig({
      ...config.db.connection.postgres,
      type: 'postgres',
      database: testDatabaseName,
    }),
    cache: {
      type: 'redis',
      options: {
        socket: {
          host: config.redis.host,
          port: config.redis.port,
        },
        password: config.redis.pass,
        username: config.redis.user,
      },
      duration: QUERY_CACHE_DURATION,
      /**
       * @todo Fix the underlying issue with the Redis client shutting down
       */
      ignoreErrors: true,
    },
    synchronize: true,
    migrationsTableName: config.db.orm.migrationsTableName,
    entities: [
      NotificationType,
      NotificationSubscription,
      NotificationDevice,
      NotificationSubscriptionNotificationType,
    ],
  });
  let postgresDatabaseService: PostgresDatabaseService;
  let notificationsRepositoryService: INotificationsRepositoryV2;

  /**
   * Creates a new database specifically for testing purposes.
   *
   * TypeORM requires a database name to initialize a datasource.
   * To create a new test database, this function first connects
   * to the default `postgres` database, allowing the new database
   * to be created for test use.
   *
   * @async
   * @function createTestDatabase
   * @returns {Promise<void>} Resolves when migrations are complete.
   */
  async function createTestDatabase(): Promise<void> {
    const testDataSource = new DataSource({
      ...postgresConfig({
        ...config.db.connection.postgres,
        type: 'postgres',
        database: 'postgres',
      }),
    });
    const testPostgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      testDataSource,
    );
    await testPostgresDatabaseService.initializeDatabaseConnection();
    await testPostgresDatabaseService
      .getDataSource()
      .query(`CREATE DATABASE ${testDatabaseName}`);
    await testPostgresDatabaseService.destroyDatabaseConnection();
  }

  /**
   * Initializes the test database connection
   *
   * @async
   * @function createDatabaseConnection
   * @returns {Promise<PostgresDatabaseService>} Returns an instance of PostgresDatabaseService
   */
  async function createDatabaseConnection(): Promise<PostgresDatabaseService> {
    const databaseService = new PostgresDatabaseService(
      mockLoggingService,
      dataSource,
    );
    await databaseService.initializeDatabaseConnection();

    return databaseService;
  }

  /**
   * Runs database migrations for the test or application database.
   *
   * This function initializes a `DatabaseMigrator` instance with the necessary
   * services (logging, database, and configuration) and executes the migration
   * process.
   *
   * @param {postgresDatabaseService} postgresDatabaseService The postgres database service instance
   *
   * @async
   * @function migrateDatabase
   * @returns {Promise<void>} Resolves when migrations are complete.
   */
  async function migrateDatabase(
    postgresDatabaseService: PostgresDatabaseService,
  ): Promise<void> {
    const migrator = new DatabaseMigrator(
      mockLoggingService,
      postgresDatabaseService,
      mockConfigService,
    );
    await migrator.migrate();
  }

  /**
   * Truncates data in specific tables used for notifications.
   *
   * This function deletes all rows from the `NotificationSubscription`,
   * `NotificationDevice`, and `NotificationSubscriptionNotificationType` tables.
   * It uses query builders to perform the deletions without conditions,
   * effectively clearing all records for test or reset purposes.
   *
   * No .where() call on any of the deletes below: TypeORM 1.1.0 rejects a
   * WHERE clause that renders as an unfiltered '1=1' as a likely mistake —
   * see counterfactual-safes.repository.integration.spec.ts for the full
   * rationale.
   *
   * @async
   * @function truncateTables
   * @returns {Promise<void>} Resolves when all specified tables are truncated.
   */
  async function truncateTables(): Promise<void> {
    const subscriptionRepository = dataSource.getRepository(
      NotificationSubscription,
    );
    const notificationDeviceRepository =
      dataSource.getRepository(NotificationDevice);
    const notificationSubscriptionNotificationTypeRepository =
      dataSource.getRepository(NotificationSubscriptionNotificationType);

    await notificationDeviceRepository.createQueryBuilder().delete().execute();

    await subscriptionRepository.createQueryBuilder().delete().execute();

    await notificationSubscriptionNotificationTypeRepository
      .createQueryBuilder()
      .delete()
      .execute();
  }

  beforeAll(async () => {
    await createTestDatabase();
    postgresDatabaseService = await createDatabaseConnection();
    await migrateDatabase(postgresDatabaseService);

    redisClient = await redisClientFactory();
    cacheService = new RedisCacheService(
      redisClient,
      mockLoggingService,
      mockConfigService,
      '',
    );
    notificationsRepositoryService = new NotificationsRepositoryV2(
      mockPushNotificationsApi,
      mockLoggingService,
      postgresDatabaseService,
      mockConfigService,
      cacheService,
    );
  });

  afterAll(async () => {
    await postgresDatabaseService.getDataSource().dropDatabase();
    await postgresDatabaseService.destroyDatabaseConnection();
    await redisClient.quit();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.restoreAllMocks();

    await truncateTables();
  });

  function getNextCacheKey(safe: ChainSafeAddress): string {
    return CacheRouter.getNotificationSubscribersCacheKey({
      chainId: safe.chainId,
      safeAddress: safe.address,
    });
  }

  function countSubscriptions(safe: ChainSafeAddress): Promise<number> {
    return dataSource.getRepository(NotificationSubscription).countBy({
      chain_id: safe.chainId,
      safe_address: safe.address,
    });
  }

  describe('the cache key of the next release', () => {
    async function subscribe(): Promise<{
      deviceUuid: UUID;
      safe: ChainSafeAddress;
    }> {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: new AuthPayload(siweAuthPayloadDtoBuilder().build()),
        upsertSubscriptionsDto,
      });
      return {
        deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
        safe: upsertSubscriptionsDto.safes[0],
      };
    }

    describe.each([
      [
        'deleteSubscription',
        (deviceUuid: UUID, safe: ChainSafeAddress): Promise<void> =>
          notificationsRepositoryService.deleteSubscription({
            deviceUuid,
            chainId: safe.chainId,
            safeAddress: safe.address,
          }),
      ],
      [
        'deleteAllSubscriptions',
        (deviceUuid: UUID, safe: ChainSafeAddress): Promise<void> =>
          notificationsRepositoryService.deleteAllSubscriptions({
            subscriptions: [
              { deviceUuid, chainId: safe.chainId, safeAddress: safe.address },
            ],
          }),
      ],
      [
        'deleteDevice',
        (deviceUuid: UUID): Promise<void> =>
          notificationsRepositoryService.deleteDevice(deviceUuid),
      ],
    ])('%s', (_, remove) => {
      it('clears it after its rows are gone', async () => {
        const { deviceUuid, safe } = await subscribe();
        const rowsAtClear: Array<number> = [];
        vi.spyOn(cacheService, 'deleteByKey').mockImplementation(
          async (key) => {
            if (key === getNextCacheKey(safe)) {
              rowsAtClear.push(await countSubscriptions(safe));
            }
            return 1;
          },
        );

        await remove(deviceUuid, safe);

        expect(rowsAtClear).toEqual([0]);
      });

      it('clears it when the commit is stored but not answered', async () => {
        const { deviceUuid, safe } = await subscribe();
        const error = new Error(faker.lorem.sentence());
        const transaction = dataSource.transaction.bind(dataSource);
        vi.spyOn(postgresDatabaseService, 'transaction').mockImplementation(
          async (change) => {
            await transaction(change);
            throw error;
          },
        );
        const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');

        await expect(remove(deviceUuid, safe)).rejects.toThrow(error);

        expect(deleteByKey).toHaveBeenCalledWith(getNextCacheKey(safe));
      });
    });

    it('is cleared by upsertSubscriptions once the rows are committed', async () => {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      const [safe] = upsertSubscriptionsDto.safes;
      const rowsAtClear: Array<number> = [];
      vi.spyOn(cacheService, 'deleteByKey').mockImplementation(async (key) => {
        if (key === getNextCacheKey(safe)) {
          rowsAtClear.push(await countSubscriptions(safe));
        }
        return 1;
      });

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: new AuthPayload(siweAuthPayloadDtoBuilder().build()),
        upsertSubscriptionsDto,
      });

      expect(rowsAtClear.at(-1)).toBe(1);
    });

    it.each([
      ['clears', 'a new', true],
      ['does not clear', 'the same', false],
    ])(
      '%s the other Safes of a device that registers %s token',
      async (_, __, isNewToken) => {
        const authPayload = new AuthPayload(
          siweAuthPayloadDtoBuilder().build(),
        );
        const previous = upsertSubscriptionsDtoBuilder()
          .with(
            'safes',
            faker.helpers.multiple(
              () => upsertSubscriptionsDtoBuilder().build().safes[0],
              { count: 2 },
            ),
          )
          .build();
        const next = upsertSubscriptionsDtoBuilder()
          .with('deviceUuid', previous.deviceUuid)
          .with('deviceType', previous.deviceType)
          .build();
        if (!isNewToken) {
          next.cloudMessagingToken = previous.cloudMessagingToken;
        }
        await notificationsRepositoryService.upsertSubscriptions({
          authPayload,
          upsertSubscriptionsDto: previous,
        });
        const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');

        await notificationsRepositoryService.upsertSubscriptions({
          authPayload,
          upsertSubscriptionsDto: next,
        });

        const cleared = deleteByKey.mock.calls.map(([key]) => key);
        for (const safe of previous.safes) {
          expect(cleared.includes(getNextCacheKey(safe))).toBe(isNewToken);
        }
        expect(cleared).toContain(getNextCacheKey(next.safes[0]));
      },
    );
  });

  describe('clearing the cached subscribers', () => {
    const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());

    function getQueryCacheKey(safe: ChainSafeAddress): string {
      return CacheRouter.getOrnCacheKey(
        'getSubscribersBySafe',
        safe.chainId,
        safe.address,
      );
    }

    async function subscribe(): Promise<UpsertSubscriptionsDto> {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
        .with('safes', [upsertSubscriptionsDtoBuilder().build().safes[0]])
        .build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      return upsertSubscriptionsDto;
    }

    describe.each([
      [
        'upsertSubscriptions',
        (dto: UpsertSubscriptionsDto): Promise<unknown> =>
          notificationsRepositoryService.upsertSubscriptions({
            authPayload,
            upsertSubscriptionsDto: {
              ...dto,
              cloudMessagingToken: faker.string.alphanumeric(),
            },
          }),
      ],
      [
        'deleteDevice',
        ({ deviceUuid }: UpsertSubscriptionsDto): Promise<unknown> =>
          notificationsRepositoryService.deleteDevice(deviceUuid as UUID),
      ],
    ])('%s while Redis fails', (_, change) => {
      it('should succeed and repeat the clears until they succeed', async () => {
        const registered = await subscribe();
        const [safe] = registered.safes;
        const deleteByKey = cacheService.deleteByKey.bind(cacheService);
        const spy = vi
          .spyOn(cacheService, 'deleteByKey')
          .mockRejectedValue(new Error(faker.lorem.sentence()));

        await change(registered);
        const cleared: Array<string> = [];
        spy.mockImplementation((key) => {
          cleared.push(key);
          return deleteByKey(key);
        });

        await vi.waitFor(() =>
          expect(cleared.toSorted()).toEqual(
            [getQueryCacheKey(safe), getNextCacheKey(safe)].toSorted(),
          ),
        );
      });

      it('should not wait for a clear that takes too long', async () => {
        const registered = await subscribe();
        const deleteByKey = vi
          .spyOn(cacheService, 'deleteByKey')
          .mockReturnValue(new Promise(() => {}));

        await expect(change(registered)).resolves.not.toThrow();

        expect(deleteByKey).toHaveBeenCalledTimes(2);
      });

      it('should clear a last time when the instance stops', async () => {
        const repository = new NotificationsRepositoryV2(
          mockPushNotificationsApi,
          mockLoggingService,
          postgresDatabaseService,
          {
            getOrThrow: (key: string) =>
              key === 'pushNotifications.clearSubscribersRetryDelayMilliseconds'
                ? 60_000
                : mockConfigService.getOrThrow(key),
          } as unknown as IConfigurationService,
          cacheService,
        );
        const registered = await subscribe();
        const deleteByKey = vi
          .spyOn(cacheService, 'deleteByKey')
          .mockRejectedValue(new Error(faker.lorem.sentence()));
        await repository.deleteDevice(registered.deviceUuid as UUID);
        deleteByKey.mockReset().mockResolvedValue(1);

        await repository.onApplicationShutdown();

        expect(deleteByKey).toHaveBeenCalledTimes(2);
      });
    });

    it('should clear a Safe that is added to a device while it is deleted', async ({
      signal,
    }) => {
      const { deviceUuid } = await subscribe();
      const [added] = upsertSubscriptionsDtoBuilder().build().safes;
      const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');
      const queryRunner = dataSource.createQueryRunner();
      let deletion: Promise<void> | undefined;
      try {
        await queryRunner.connect();
        await queryRunner.startTransaction();
        const device = await queryRunner.manager.findOneOrFail(
          NotificationDevice,
          {
            where: { device_uuid: deviceUuid as UUID },
            lock: { mode: 'pessimistic_write' },
          },
        );
        await queryRunner.manager.insert(NotificationSubscription, {
          chain_id: added.chainId,
          safe_address: added.address,
          signer_address: null,
          push_notification_device: device,
        });

        deletion = notificationsRepositoryService.deleteDevice(
          deviceUuid as UUID,
        );
        await waitUntilBlockedBy({
          dataSource,
          holder: queryRunner,
          call: deletion,
          signal,
        });
        await queryRunner.commitTransaction();
      } finally {
        if (queryRunner.isTransactionActive) {
          await queryRunner.rollbackTransaction();
        }
        await queryRunner.release();
        await deletion;
      }

      expect(deleteByKey).toHaveBeenCalledWith(getNextCacheKey(added));
    });

    it('should clear the keys of the checksummed address', async () => {
      const upsertSubscriptionsDto = await subscribe();
      const [safe] = upsertSubscriptionsDtoBuilder().build().safes;
      const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');

      // With the same token, so the addresses are those of the request
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: {
          ...upsertSubscriptionsDto,
          safes: [{ ...safe, address: safe.address.toLowerCase() as Address }],
        },
      });

      expect(deleteByKey.mock.calls).toEqual([
        [getQueryCacheKey(safe)],
        [getNextCacheKey(safe)],
      ]);
    });

    it('should clear a Safe with several signers on the device once', async () => {
      const upsertSubscriptionsDto = await subscribe();
      const [safe] = upsertSubscriptionsDto.safes;
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: new AuthPayload(siweAuthPayloadDtoBuilder().build()),
        upsertSubscriptionsDto,
      });
      await expect(countSubscriptions(safe)).resolves.toBe(2);
      const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');

      await notificationsRepositoryService.deleteDevice(
        upsertSubscriptionsDto.deviceUuid as UUID,
      );

      expect(deleteByKey.mock.calls).toEqual([
        [getQueryCacheKey(safe)],
        [getNextCacheKey(safe)],
      ]);
    });

    it('should register a device without Safes', async () => {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
        .with('safes', [])
        .build();
      const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');

      await expect(
        notificationsRepositoryService.upsertSubscriptions({
          authPayload: new AuthPayload(siweAuthPayloadDtoBuilder().build()),
          upsertSubscriptionsDto,
        }),
      ).resolves.toEqual({ deviceUuid: upsertSubscriptionsDto.deviceUuid });
      expect(deleteByKey).not.toHaveBeenCalled();
    });
  });

  describe('upsertSubscription()', () => {
    it('Should insert a new device when upserting a subscription', async () => {
      vi.spyOn(dataSource, 'transaction');
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const notificationDeviceRepository =
        dataSource.getRepository(NotificationDevice);
      const device = await notificationDeviceRepository.findOneBy({
        device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
      });

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(device).toHaveProperty('device_uuid');
      expect(device?.device_uuid).toBe(upsertSubscriptionsDto.deviceUuid);
    });

    it('Should remove subscriptions cache when upserting a subscription', async () => {
      vi.spyOn(dataSource, 'transaction');
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      const cacheKeys: Array<string> = [];
      for (const safe of upsertSubscriptionsDto.safes) {
        const cacheKey = CacheRouter.getOrnCacheKey(
          'getSubscribersBySafe',
          safe.chainId,
          safe.address,
        );
        cacheKeys.push(cacheKey);
        await notificationsRepositoryService.getSubscribersBySafe({
          chainId: safe.chainId,
          safeAddress: safe.address,
        });
      }
      const cacheResult: Array<string> = [];
      for (const cacheKey of cacheKeys) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResult.push(result.identifier);
        }
      }

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      const cacheResultNew: Array<string> = [];
      for (const cacheKey of cacheKeys) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResultNew.push(result.identifier);
        }
      }

      expect(cacheResult).toHaveLength(upsertSubscriptionsDto.safes.length);
      expect(cacheResultNew).toHaveLength(0);
    });

    it('Should not remove other devices subscriptions cache when upserting a new subscription', async () => {
      vi.spyOn(dataSource, 'transaction');
      const authPayloadDto_1 = siweAuthPayloadDtoBuilder().build();
      const authPayloadDto_2 = siweAuthPayloadDtoBuilder().build();
      const authPayload_1 = new AuthPayload(authPayloadDto_1);
      const upsertSubscriptionsDto_1 = upsertSubscriptionsDtoBuilder().build();
      const authPayload_2 = new AuthPayload(authPayloadDto_2);
      const upsertSubscriptionsDto_2 = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: authPayload_1,
        upsertSubscriptionsDto: upsertSubscriptionsDto_1,
      });

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: authPayload_2,
        upsertSubscriptionsDto: upsertSubscriptionsDto_2,
      });

      const cacheKeys_1: Array<string> = [];
      for (const safe of upsertSubscriptionsDto_1.safes) {
        const cacheKey = CacheRouter.getOrnCacheKey(
          'getSubscribersBySafe',
          safe.chainId,
          safe.address,
        );
        cacheKeys_1.push(cacheKey);
        await notificationsRepositoryService.getSubscribersBySafe({
          chainId: safe.chainId,
          safeAddress: safe.address,
        });
      }
      const cacheKeys_2: Array<string> = [];
      for (const safe of upsertSubscriptionsDto_2.safes) {
        const cacheKey = CacheRouter.getOrnCacheKey(
          'getSubscribersBySafe',
          safe.chainId,
          safe.address,
        );
        cacheKeys_2.push(cacheKey);
        await notificationsRepositoryService.getSubscribersBySafe({
          chainId: safe.chainId,
          safeAddress: safe.address,
        });
      }

      const cacheResult_1_old: Array<string> = [];
      for (const cacheKey of cacheKeys_1) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResult_1_old.push(result.identifier);
        }
      }
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: authPayload_1,
        upsertSubscriptionsDto: upsertSubscriptionsDto_1,
      });
      const cacheResult_1_new: Array<string> = [];
      for (const cacheKey of cacheKeys_1) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResult_1_new.push(result.identifier);
        }
      }

      const cacheResult_2: Array<string> = [];
      for (const cacheKey of cacheKeys_2) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResult_2.push(result.identifier);
        }
      }

      expect(cacheResult_1_old).toHaveLength(
        upsertSubscriptionsDto_1.safes.length,
      );
      expect(cacheResult_1_new).toHaveLength(0);
      expect(cacheResult_2).toHaveLength(upsertSubscriptionsDto_2.safes.length);
    });

    it('Should deletePreviousSubscriptions() when upserting a subscription', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      const subscriptionBeforeRemoval =
        await notificationSubscriptionRepository.findOneBy({
          signer_address: authPayload.signer_address,
          chain_id: upsertSubscriptionsDto.safes[0].chainId,
          safe_address: upsertSubscriptionsDto.safes[0].address,
        });
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      const subscriptionAfterRemoval =
        await notificationSubscriptionRepository.findOne({
          where: {
            signer_address: authPayload.signer_address,
            chain_id: upsertSubscriptionsDto.safes[0].chainId,
            safe_address: upsertSubscriptionsDto.safes[0].address,
            push_notification_device: {
              device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
            },
          },
          relations: { push_notification_device: true },
        });

      expect(subscriptionBeforeRemoval).toHaveProperty('chain_id');
      expect(subscriptionBeforeRemoval?.id).not.toEqual(
        subscriptionAfterRemoval?.id,
      );
    });

    it('Should upsert a new subscription object when upserting subscriptions', async () => {
      vi.spyOn(dataSource, 'transaction');
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      const upsertSubscriptionResult =
        await notificationsRepositoryService.upsertSubscriptions({
          authPayload,
          upsertSubscriptionsDto,
        });

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );

      const subscription = await notificationSubscriptionRepository.findBy({
        signer_address: authPayload.signer_address,
        chain_id: upsertSubscriptionsDto.safes[0].chainId,
        safe_address: upsertSubscriptionsDto.safes[0].address,
        push_notification_device: {
          device_uuid: upsertSubscriptionResult.deviceUuid,
        },
      });

      expect(subscription).toHaveLength(1);
    });

    it('Should upsert subscription notification types object when upserting subscriptions', async () => {
      vi.spyOn(dataSource, 'transaction');
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      const upsertSubscriptionResult =
        await notificationsRepositoryService.upsertSubscriptions({
          authPayload,
          upsertSubscriptionsDto,
        });

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );
      const notificationSubscriptionNotificationTypeRepository =
        dataSource.getRepository(NotificationSubscriptionNotificationType);

      const subscriptions: Array<NotificationSubscription> = [];
      for (const safe of upsertSubscriptionsDto.safes) {
        const subscriptionQuery =
          await notificationSubscriptionRepository.findBy({
            signer_address: authPayload.signer_address,
            chain_id: safe.chainId,
            safe_address: safe.address,
            push_notification_device: {
              device_uuid: upsertSubscriptionResult.deviceUuid,
            },
          });
        subscriptions.push(...subscriptionQuery);
      }

      const subscriptionIds = subscriptions.map(
        (subscription) => subscription.id,
      );
      const subscriptionNotificationTypes =
        await notificationSubscriptionNotificationTypeRepository.find({
          where: {
            notification_subscription: {
              id: In(subscriptionIds),
            },
          },
          relations: {
            notification_type: true,
            notification_subscription: true,
          },
        });

      const upsertNotificationTypes: Array<string> = [];
      for (const safe of upsertSubscriptionsDto.safes) {
        upsertNotificationTypes.push(...safe.notificationTypes);
      }

      expect(upsertNotificationTypes.length).toBe(
        subscriptionNotificationTypes.length,
      );
      for (const subscriptionNotificationType of subscriptionNotificationTypes) {
        expect(upsertNotificationTypes).toContain(
          subscriptionNotificationType.notification_type.name,
        );
      }
    });

    it('Should not commit if a new subscription object cannot be upserted', async () => {
      await dataSource.transaction(
        async (entityManager: EntityManager): Promise<unknown> => {
          const databaseTransaction = entityManager;

          vi.spyOn(postgresDatabaseService, 'transaction').mockImplementation(
            <T>(
              runInTransaction: (entityManager: EntityManager) => Promise<T>,
            ): Promise<T> => {
              return runInTransaction(databaseTransaction);
            },
          );

          vi.spyOn(databaseTransaction, 'upsert').mockImplementationOnce(() => {
            throw new Error('Error');
          });

          const authPayloadDto = siweAuthPayloadDtoBuilder().build();
          const authPayload = new AuthPayload(authPayloadDto);
          const upsertSubscriptionsDto =
            upsertSubscriptionsDtoBuilder().build();

          try {
            await notificationsRepositoryService.upsertSubscriptions({
              authPayload,
              upsertSubscriptionsDto,
            });
          } catch {
            //
          }

          const notificationSubscriptionRepository =
            entityManager.getRepository(NotificationSubscription);
          const notificationDeviceRepository =
            entityManager.getRepository(NotificationDevice);
          const subscription =
            await notificationSubscriptionRepository.findOneBy({
              signer_address: authPayload.signer_address,
              chain_id: upsertSubscriptionsDto.safes[0].chainId,
              safe_address: upsertSubscriptionsDto.safes[0].address,
            });

          const device = await notificationDeviceRepository.findOneBy({
            device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
          });

          expect(device).toBeNull();
          expect(subscription).toBeNull();

          return;
        },
      );
    });
  });

  describe('getSafeSubscription()', () => {
    it('Should return a safe subscriptions successfully', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      const subscriptions =
        await notificationsRepositoryService.getSafeSubscription({
          authPayload,
          deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
          chainId: upsertSubscriptionsDto.safes[0].chainId,
          safeAddress: upsertSubscriptionsDto.safes[0].address,
        });

      for (const subscription of subscriptions) {
        expect(NotificationTypeEnum).toHaveProperty(subscription.name);
      }
    });
    it('Should return an empty array if no subscriptions found', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      const subscriptions =
        await notificationsRepositoryService.getSafeSubscription({
          authPayload,
          deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
          chainId: upsertSubscriptionsDto.safes[0].chainId,
          safeAddress: upsertSubscriptionsDto.safes[0].address,
        });

      expect(subscriptions).toHaveLength(0);
    });
  });

  describe('getSubscribersBySafe()', () => {
    it('Should get safe subscribers successfully', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const secondAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const secondAuthPayload = new AuthPayload(secondAuthPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: secondAuthPayload,
        upsertSubscriptionsDto,
      });

      const safeSubscriptions =
        await notificationsRepositoryService.getSubscribersBySafe({
          chainId: upsertSubscriptionsDto.safes[0].chainId,
          safeAddress: upsertSubscriptionsDto.safes[0].address,
        });

      expect(safeSubscriptions).toHaveLength(2);

      const safeSubscription = safeSubscriptions.find(
        (subscription) =>
          subscription.subscriber === authPayload.signer_address,
      );
      const secondSafeSubscription = safeSubscriptions.find(
        (subscription) =>
          subscription.subscriber === secondAuthPayload.signer_address,
      );

      expect(safeSubscription).toHaveProperty('subscriber');
      expect(secondSafeSubscription).toHaveProperty('subscriber');
    });

    it('Should cache safe subscribers successfully', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const secondAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const secondAuthPayload = new AuthPayload(secondAuthPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: secondAuthPayload,
        upsertSubscriptionsDto,
      });

      await notificationsRepositoryService.getSubscribersBySafe({
        chainId: upsertSubscriptionsDto.safes[0].chainId,
        safeAddress: upsertSubscriptionsDto.safes[0].address,
      });

      const cacheKey = CacheRouter.getOrnCacheKey(
        'getSubscribersBySafe',
        upsertSubscriptionsDto.safes[0].chainId,
        upsertSubscriptionsDto.safes[0].address,
      );

      const cacheResult = await dataSource.queryResultCache?.getFromCache({
        identifier: cacheKey,
        duration: QUERY_CACHE_DURATION,
      });

      expect(cacheResult?.identifier).toBeTruthy();
    });

    it('Should return an empty array if no subscriber exists', async () => {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      const safeSubscriptions =
        await notificationsRepositoryService.getSubscribersBySafe({
          chainId: upsertSubscriptionsDto.safes[0].chainId,
          safeAddress: upsertSubscriptionsDto.safes[0].address,
        });

      expect(safeSubscriptions).toHaveLength(0);
    });
  });

  describe('deleteSubscription()', () => {
    it('Should delete a subscription successfully', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );

      const subscriptionBeforeRemoval =
        await notificationSubscriptionRepository.findBy({
          safe_address: upsertSubscriptionsDto.safes[0].address,
          chain_id: upsertSubscriptionsDto.safes[0].chainId,
          signer_address: authPayload.signer_address,
        });

      await notificationsRepositoryService.deleteSubscription({
        deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
        chainId: upsertSubscriptionsDto.safes[0].chainId,
        safeAddress: upsertSubscriptionsDto.safes[0].address,
      });

      const subscriptionAfterRemoval =
        await notificationSubscriptionRepository.findBy({
          safe_address: upsertSubscriptionsDto.safes[0].address,
          chain_id: upsertSubscriptionsDto.safes[0].chainId,
          signer_address: authPayload.signer_address,
        });

      expect(subscriptionBeforeRemoval).toHaveLength(1);
      expect(subscriptionAfterRemoval).toHaveLength(0);
    });

    it('Should remove cache when deleting a subscription', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const cacheKeys: Array<string> = [];
      for (const safe of upsertSubscriptionsDto.safes) {
        const cacheKey = CacheRouter.getOrnCacheKey(
          'getSubscribersBySafe',
          safe.chainId,
          safe.address,
        );
        cacheKeys.push(cacheKey);
        await notificationsRepositoryService.getSubscribersBySafe({
          chainId: safe.chainId,
          safeAddress: safe.address,
        });
      }

      const cacheResult: Array<string> = [];
      for (const cacheKey of cacheKeys) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResult.push(result.identifier);
        }
      }

      for (const safe of upsertSubscriptionsDto.safes) {
        await notificationsRepositoryService.deleteSubscription({
          deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
          chainId: safe.chainId,
          safeAddress: safe.address,
        });
      }

      const cacheResultAfterRemoval: Array<string> = [];
      for (const cacheKey of cacheKeys) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResultAfterRemoval.push(result.identifier);
        }
      }

      expect(cacheResult).toHaveLength(upsertSubscriptionsDto.safes.length);
      expect(cacheResultAfterRemoval).toHaveLength(0);
    });

    it('Should throw NotFoundException if a subscription does not exist', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );
      vi.spyOn(notificationSubscriptionRepository, 'remove');

      const subscription = await notificationSubscriptionRepository.findBy({
        safe_address: upsertSubscriptionsDto.safes[0].address,
        chain_id: upsertSubscriptionsDto.safes[0].chainId,
        signer_address: authPayload.signer_address,
      });

      const result = notificationsRepositoryService.deleteSubscription({
        deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
        chainId: upsertSubscriptionsDto.safes[0].chainId,
        safeAddress: upsertSubscriptionsDto.safes[0].address,
      });

      await expect(result).rejects.toThrow(
        new NotFoundException('No Subscription Found!'),
      );
      expect(subscription).toHaveLength(0);
    });

    it('Should not try to remove if a subscription does not exist', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );
      vi.spyOn(notificationSubscriptionRepository, 'remove');

      const subscription = await notificationSubscriptionRepository.findBy({
        safe_address: upsertSubscriptionsDto.safes[0].address,
        chain_id: upsertSubscriptionsDto.safes[0].chainId,
        signer_address: authPayload.signer_address,
      });

      const result = notificationsRepositoryService.deleteSubscription({
        deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
        chainId: upsertSubscriptionsDto.safes[0].chainId,
        safeAddress: upsertSubscriptionsDto.safes[0].address,
      });

      await expect(result).rejects.toThrow();
      expect(subscription).toHaveLength(0);
      expect(notificationSubscriptionRepository.remove).not.toHaveBeenCalled();
    });
  });

  describe('deleteDevice()', () => {
    it('Should delete a device successfully', async () => {
      const deviceDto = notificationDeviceBuilder()
        .with('id', faker.number.int({ min: 1, max: 1999 }))
        .build();

      const notificationDeviceRepository =
        dataSource.getRepository(NotificationDevice);
      const device = await notificationDeviceRepository.save(deviceDto);

      await notificationsRepositoryService.deleteDevice(device.device_uuid);

      const findDevice = await notificationDeviceRepository.findOneBy({
        id: device.id,
      });

      expect(findDevice).toBeNull();
    });

    it('Should throw NotFoundException if a uuid does not exist', async () => {
      const deviceDto = notificationDeviceBuilder()
        .with('id', faker.number.int({ min: 1, max: 1999 }))
        .build();

      const result = notificationsRepositoryService.deleteDevice(
        deviceDto.device_uuid,
      );

      await expect(result).rejects.toThrow(
        new NotFoundException('No Device Found!'),
      );
    });

    it('Should delete a device with its subscription', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const notificationDeviceRepository =
        dataSource.getRepository(NotificationDevice);

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );

      await notificationsRepositoryService.deleteDevice(
        upsertSubscriptionsDto.deviceUuid as UUID,
      );

      const device = await notificationDeviceRepository.find({
        where: {
          device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
        },
      });
      const subscription = await notificationSubscriptionRepository.find({
        where: {
          push_notification_device: {
            device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
          },
        },
      });

      expect(device).toHaveLength(0);
      expect(subscription).toHaveLength(0);
    });

    it('Should remove device subscriptions cache when deleting a device', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const cacheKeys: Array<string> = [];
      for (const safe of upsertSubscriptionsDto.safes) {
        const cacheKey = CacheRouter.getOrnCacheKey(
          'getSubscribersBySafe',
          safe.chainId,
          safe.address,
        );
        cacheKeys.push(cacheKey);
        await notificationsRepositoryService.getSubscribersBySafe({
          chainId: safe.chainId,
          safeAddress: safe.address,
        });
      }

      const cacheResult: Array<string> = [];
      for (const cacheKey of cacheKeys) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResult.push(result.identifier);
        }
      }

      await notificationsRepositoryService.deleteDevice(
        upsertSubscriptionsDto.deviceUuid as UUID,
      );

      const cacheResultAfterRemoval: Array<string> = [];
      for (const cacheKey of cacheKeys) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResultAfterRemoval.push(result.identifier);
        }
      }

      expect(cacheResult).toHaveLength(upsertSubscriptionsDto.safes.length);
      expect(cacheResultAfterRemoval).toHaveLength(0);
    });
  });

  describe('deleteAllSubscriptions()', () => {
    it('Should delete all subscriptions successfully', async () => {
      const authPayloadDto1 = siweAuthPayloadDtoBuilder().build();
      const authPayload1 = new AuthPayload(authPayloadDto1);
      const upsertSubscriptionsDto1 = upsertSubscriptionsDtoBuilder().build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: authPayload1,
        upsertSubscriptionsDto: upsertSubscriptionsDto1,
      });

      const authPayloadDto2 = siweAuthPayloadDtoBuilder().build();
      const authPayload2 = new AuthPayload(authPayloadDto2);
      const upsertSubscriptionsDto2 = upsertSubscriptionsDtoBuilder().build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: authPayload2,
        upsertSubscriptionsDto: upsertSubscriptionsDto2,
      });

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );

      const subscriptionsBeforeDeletion =
        await notificationSubscriptionRepository.find();

      const deleteAllSubscriptionsDto = [
        {
          chainId: upsertSubscriptionsDto1.safes[0].chainId,
          deviceUuid: upsertSubscriptionsDto1.deviceUuid as UUID,
          safeAddress: upsertSubscriptionsDto1.safes[0].address,
        },
        {
          chainId: upsertSubscriptionsDto2.safes[0].chainId,
          deviceUuid: upsertSubscriptionsDto2.deviceUuid as UUID,
          safeAddress: upsertSubscriptionsDto2.safes[0].address,
        },
      ];

      await notificationsRepositoryService.deleteAllSubscriptions({
        subscriptions: deleteAllSubscriptionsDto,
      });

      const remainingSubscriptions =
        await notificationSubscriptionRepository.find({
          where: [
            {
              chain_id: upsertSubscriptionsDto1.safes[0].chainId,
              safe_address: upsertSubscriptionsDto1.safes[0].address,
              push_notification_device: {
                device_uuid: upsertSubscriptionsDto1.deviceUuid as UUID,
              },
            },
            {
              chain_id: upsertSubscriptionsDto2.safes[0].chainId,
              safe_address: upsertSubscriptionsDto2.safes[0].address,
              push_notification_device: {
                device_uuid: upsertSubscriptionsDto2.deviceUuid as UUID,
              },
            },
          ],
        });

      expect(subscriptionsBeforeDeletion.length).toBeGreaterThan(0);
      expect(remainingSubscriptions).toHaveLength(0);
    });

    it('Should throw NotFoundException if no subscriptions are found', async () => {
      const deleteAllSubscriptionsDto = [
        {
          chainId: faker.string.numeric(),
          deviceUuid: fakeUuid(),
          safeAddress: getAddress(faker.finance.ethereumAddress()),
        },
      ];

      const result = notificationsRepositoryService.deleteAllSubscriptions({
        subscriptions: deleteAllSubscriptionsDto,
      });

      await expect(result).rejects.toThrow(
        new NotFoundException('No Subscription Found!'),
      );
    });

    it('Should clear cache for all deleted subscriptions', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const cacheKeys: Array<string> = [];
      for (const safe of upsertSubscriptionsDto.safes) {
        const cacheKey = CacheRouter.getOrnCacheKey(
          'getSubscribersBySafe',
          safe.chainId,
          safe.address,
        );
        cacheKeys.push(cacheKey);
        await notificationsRepositoryService.getSubscribersBySafe({
          chainId: safe.chainId,
          safeAddress: safe.address,
        });
      }

      const cacheResult: Array<string> = [];
      for (const cacheKey of cacheKeys) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResult.push(result.identifier);
        }
      }

      const deleteAllSubscriptionsDto = upsertSubscriptionsDto.safes.map(
        (safe) => ({
          chainId: safe.chainId,
          deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
          safeAddress: safe.address,
        }),
      );

      await notificationsRepositoryService.deleteAllSubscriptions({
        subscriptions: deleteAllSubscriptionsDto,
      });

      const cacheResultAfterDeletion: Array<string> = [];
      for (const cacheKey of cacheKeys) {
        const result = await dataSource.queryResultCache?.getFromCache({
          identifier: cacheKey,
          duration: QUERY_CACHE_DURATION,
        });
        if (result?.identifier) {
          cacheResultAfterDeletion.push(result.identifier);
        }
      }

      expect(cacheResult).toHaveLength(upsertSubscriptionsDto.safes.length);
      expect(cacheResultAfterDeletion).toHaveLength(0);
    });

    it('Should only delete matching subscriptions', async () => {
      const authPayloadDto1 = siweAuthPayloadDtoBuilder().build();
      const authPayload1 = new AuthPayload(authPayloadDto1);
      const upsertSubscriptionsDto1 = upsertSubscriptionsDtoBuilder().build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: authPayload1,
        upsertSubscriptionsDto: upsertSubscriptionsDto1,
      });

      const authPayloadDto2 = siweAuthPayloadDtoBuilder().build();
      const authPayload2 = new AuthPayload(authPayloadDto2);
      const upsertSubscriptionsDto2 = upsertSubscriptionsDtoBuilder().build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: authPayload2,
        upsertSubscriptionsDto: upsertSubscriptionsDto2,
      });

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );

      const deleteAllSubscriptionsDto = [
        {
          chainId: upsertSubscriptionsDto1.safes[0].chainId,
          deviceUuid: upsertSubscriptionsDto1.deviceUuid as UUID,
          safeAddress: upsertSubscriptionsDto1.safes[0].address,
        },
      ];

      await notificationsRepositoryService.deleteAllSubscriptions({
        subscriptions: deleteAllSubscriptionsDto,
      });

      const firstSubscription = await notificationSubscriptionRepository.find({
        where: {
          chain_id: upsertSubscriptionsDto1.safes[0].chainId,
          safe_address: upsertSubscriptionsDto1.safes[0].address,
          push_notification_device: {
            device_uuid: upsertSubscriptionsDto1.deviceUuid as UUID,
          },
        },
      });

      const secondSubscription = await notificationSubscriptionRepository.find({
        where: {
          chain_id: upsertSubscriptionsDto2.safes[0].chainId,
          safe_address: upsertSubscriptionsDto2.safes[0].address,
          push_notification_device: {
            device_uuid: upsertSubscriptionsDto2.deviceUuid as UUID,
          },
        },
      });

      expect(firstSubscription).toHaveLength(0);
      expect(secondSubscription).toHaveLength(1);
    });

    it('Should delete subscriptions with specific signerAddress when provided', async () => {
      const signerAddress = getAddress(faker.finance.ethereumAddress());
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', signerAddress)
        .build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );

      const deleteAllSubscriptionsDto = deleteAllSubscriptionsDtoBuilder()
        .with('subscriptions', [
          {
            chainId: upsertSubscriptionsDto.safes[0].chainId,
            deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
            safeAddress: upsertSubscriptionsDto.safes[0].address,
            signerAddress,
          },
        ])
        .build().subscriptions;

      await notificationsRepositoryService.deleteAllSubscriptions({
        subscriptions: deleteAllSubscriptionsDto,
      });

      const remainingSubscriptions =
        await notificationSubscriptionRepository.find({
          where: {
            chain_id: upsertSubscriptionsDto.safes[0].chainId,
            safe_address: upsertSubscriptionsDto.safes[0].address,
            push_notification_device: {
              device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
            },
            signer_address: signerAddress,
          },
        });

      expect(remainingSubscriptions).toHaveLength(0);
    });

    it('Should not delete subscriptions with different signerAddress when signerAddress is specified', async () => {
      const signerAddress1 = getAddress(faker.finance.ethereumAddress());
      const signerAddress2 = getAddress(faker.finance.ethereumAddress());
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );

      // Manually update a subscription to have signerAddress1
      const subscriptions = await notificationSubscriptionRepository.find({
        where: {
          chain_id: upsertSubscriptionsDto.safes[0].chainId,
          safe_address: upsertSubscriptionsDto.safes[0].address,
          push_notification_device: {
            device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
          },
        },
      });

      expect(subscriptions).toHaveLength(1);

      // Update the subscription to have signerAddress1
      await notificationSubscriptionRepository.update(subscriptions[0].id, {
        signer_address: signerAddress1,
      });

      const deleteAllSubscriptionsDto = deleteAllSubscriptionsDtoBuilder()
        .with('subscriptions', [
          {
            chainId: upsertSubscriptionsDto.safes[0].chainId,
            deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
            safeAddress: upsertSubscriptionsDto.safes[0].address,
            signerAddress: signerAddress2, // Different signer address
          },
        ])
        .build().subscriptions;

      const result = notificationsRepositoryService.deleteAllSubscriptions({
        subscriptions: deleteAllSubscriptionsDto,
      });

      // Should throw NotFoundException since no subscription matches the different signerAddress
      await expect(result).rejects.toThrow(
        new NotFoundException('No Subscription Found!'),
      );

      // The subscription with signerAddress1 should still exist
      const remainingSubscriptions =
        await notificationSubscriptionRepository.find({
          where: {
            chain_id: upsertSubscriptionsDto.safes[0].chainId,
            safe_address: upsertSubscriptionsDto.safes[0].address,
            push_notification_device: {
              device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
            },
            signer_address: signerAddress1,
          },
        });

      expect(remainingSubscriptions).toHaveLength(1);
    });

    it('Should delete subscriptions with null signerAddress when explicitly set to null', async () => {
      const authPayload = new AuthPayload();
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );

      // Find and update a subscription to have null signerAddress
      const subscriptions = await notificationSubscriptionRepository.find({
        where: {
          chain_id: upsertSubscriptionsDto.safes[0].chainId,
          safe_address: upsertSubscriptionsDto.safes[0].address,
          push_notification_device: {
            device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
          },
        },
      });

      expect(subscriptions).toHaveLength(1);

      // Ensure the subscription has null signerAddress (it should by default)
      expect(subscriptions[0].signer_address).toBe(null);

      const deleteAllSubscriptionsDto = deleteAllSubscriptionsDtoBuilder()
        .with('subscriptions', [
          {
            chainId: upsertSubscriptionsDto.safes[0].chainId,
            deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
            safeAddress: upsertSubscriptionsDto.safes[0].address,
            signerAddress: null, // Explicitly set to null
          },
        ])
        .build().subscriptions;

      await notificationsRepositoryService.deleteAllSubscriptions({
        subscriptions: deleteAllSubscriptionsDto,
      });

      const remainingSubscriptions =
        await notificationSubscriptionRepository.find({
          where: {
            chain_id: upsertSubscriptionsDto.safes[0].chainId,
            safe_address: upsertSubscriptionsDto.safes[0].address,
            push_notification_device: {
              device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
            },
          },
        });

      expect(remainingSubscriptions).toHaveLength(0);
    });

    it('Should not delete subscriptions with null signerAddress when filtering by specific address', async () => {
      const specificSignerAddress = getAddress(faker.finance.ethereumAddress());
      const authPayload = new AuthPayload();
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const notificationSubscriptionRepository = dataSource.getRepository(
        NotificationSubscription,
      );

      // Verify the subscription has null signerAddress
      const subscriptions = await notificationSubscriptionRepository.find({
        where: {
          chain_id: upsertSubscriptionsDto.safes[0].chainId,
          safe_address: upsertSubscriptionsDto.safes[0].address,
          push_notification_device: {
            device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
          },
        },
      });

      expect(subscriptions).toHaveLength(1);
      expect(subscriptions[0].signer_address).toBe(null);

      const deleteAllSubscriptionsDto = deleteAllSubscriptionsDtoBuilder()
        .with('subscriptions', [
          {
            chainId: upsertSubscriptionsDto.safes[0].chainId,
            deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
            safeAddress: upsertSubscriptionsDto.safes[0].address,
            signerAddress: specificSignerAddress, // Specific address, not null
          },
        ])
        .build().subscriptions;

      const result = notificationsRepositoryService.deleteAllSubscriptions({
        subscriptions: deleteAllSubscriptionsDto,
      });

      // Should throw NotFoundException since subscription has null signer_address, not the specific address
      await expect(result).rejects.toThrow(
        new NotFoundException('No Subscription Found!'),
      );

      // The subscription with null signerAddress should still exist
      const remainingSubscriptions =
        await notificationSubscriptionRepository.find({
          where: {
            chain_id: upsertSubscriptionsDto.safes[0].chainId,
            safe_address: upsertSubscriptionsDto.safes[0].address,
            push_notification_device: {
              device_uuid: upsertSubscriptionsDto.deviceUuid as UUID,
            },
          },
        });

      expect(remainingSubscriptions).toHaveLength(1);
      expect(remainingSubscriptions[0].signer_address).toBe(null);
    });
  });
});
