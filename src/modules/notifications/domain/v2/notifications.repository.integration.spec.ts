// SPDX-License-Identifier: FSL-1.1-MIT

import type { UUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { faker } from '@faker-js/faker';
import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { DataSource, type EntityManager, In, Repository } from 'typeorm';
import { type Address, getAddress } from 'viem';
import type { MockedObject, MockInstance } from 'vitest';
import { waitUntilBlockedBy } from '#/__tests__/util/wait-until-blocked-by';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import type { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { UnregisteredTokenError } from '#/datasources/push-notifications-api/entities/unregistered-token.error';
import { FirebaseCloudMessagingApiService } from '#/datasources/push-notifications-api/firebase-cloud-messaging-api.service';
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
import { NotificationType as NotificationTypeEnum } from '#/modules/notifications/domain/v2/entities/notification.entity';
import type { UpsertSubscriptionsDto } from '#/modules/notifications/domain/v2/entities/upsert-subscriptions.dto.entity';
import { NotificationsRepositoryV2 } from '#/modules/notifications/domain/v2/notifications.repository';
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
  // Longer than any change in these tests, and short enough to wait for
  const writeWindowMilliseconds = 200;
  const mockConfigService = {
    getOrThrow: vi.fn().mockImplementation((key: string) => {
      if (key === 'db.migrator.numberOfRetries') {
        return config.db.migrator.numberOfRetries;
      }
      if (key === 'db.migrator.retryAfterMs') {
        return config.db.migrator.retryAfterMs;
      }
      if (key === 'pushNotifications.getSubscribersBySafeTtlMilliseconds') {
        return faker.number.int({
          min: 10000,
          max: 70000,
        });
      }
      if (key === 'pushNotifications.clearSubscribersGiveUpAfterMilliseconds') {
        return 60_000;
      }
      if (key === 'pushNotifications.clearSubscribersWaitMilliseconds') {
        return 100;
      }
      if (key === 'pushNotifications.clearSubscribersRetryDelayMilliseconds') {
        return 20;
      }
      if (key === 'pushNotifications.subscriberWriteWindowMilliseconds') {
        return writeWindowMilliseconds;
      }
    }),
  } as MockedObject<ConfigService>;
  const config = configuration();
  const testDatabaseName = faker.string.alpha({ length: 10, casing: 'lower' });
  const cacheService = new FakeCacheService();
  const dataSource = new DataSource({
    ...postgresConfig({
      ...config.db.connection.postgres,
      type: 'postgres',
      database: testDatabaseName,
    }),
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
  let notificationsRepositoryService: NotificationsRepositoryV2;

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
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.restoreAllMocks();

    await truncateTables();
    cacheService.clear();
  });

  type ChainSafe = Pick<
    UpsertSubscriptionsDto['safes'][number],
    'chainId' | 'address'
  >;

  function getPreviousReleaseKey(safe: ChainSafe): string {
    return CacheRouter.getOrnCacheKey(
      'getSubscribersBySafe',
      safe.chainId,
      safe.address,
    );
  }

  function getCacheDir(safe: ChainSafe): CacheDir {
    return CacheRouter.getNotificationSubscribersCacheDir({
      chainId: safe.chainId,
      safeAddress: safe.address,
    });
  }

  // Repeats the read until the write window of the setup is over
  async function cacheSubscribers(safes: Array<ChainSafe>): Promise<void> {
    for (const safe of safes) {
      await vi.waitFor(
        async () => {
          await notificationsRepositoryService.getSubscribersBySafe({
            chainId: safe.chainId,
            safeAddress: safe.address,
          });
          expect(await cacheService.hGet(getCacheDir(safe))).not.toBeNull();
        },
        { interval: 1 },
      );
    }
  }

  function failToClear(safe: ChainSafe, error: Error): MockInstance {
    const deleteByKey = cacheService.deleteByKey.bind(cacheService);
    return vi
      .spyOn(cacheService, 'deleteByKey')
      .mockImplementation((...args) =>
        args[0] === getCacheDir(safe).key
          ? Promise.reject(error)
          : deleteByKey(...args),
      );
  }

  async function getCachedSafes(
    safes: Array<ChainSafe>,
  ): Promise<Array<ChainSafe>> {
    const cached = await Promise.all(
      safes.map((safe) => cacheService.hGet(getCacheDir(safe))),
    );
    return safes.filter((_, i) => cached[i] !== null);
  }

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
      const safes = upsertSubscriptionsDto.safes;
      await cacheSubscribers(safes);
      const cacheResult = await getCachedSafes(safes);

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      const cacheResultNew = await getCachedSafes(safes);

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

      const safes_1 = upsertSubscriptionsDto_1.safes;
      await cacheSubscribers(safes_1);
      const safes_2 = upsertSubscriptionsDto_2.safes;
      await cacheSubscribers(safes_2);

      const cacheResult_1_old = await getCachedSafes(safes_1);
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: authPayload_1,
        upsertSubscriptionsDto: upsertSubscriptionsDto_1,
      });
      const cacheResult_1_new = await getCachedSafes(safes_1);

      const cacheResult_2 = await getCachedSafes(safes_2);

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

  describe('unregistered tokens', () => {
    async function subscribe(
      deviceUuid: UUID,
    ): Promise<UpsertSubscriptionsDto> {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
        .with('deviceUuid', deviceUuid)
        .build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: new AuthPayload(siweAuthPayloadDtoBuilder().build()),
        upsertSubscriptionsDto,
      });
      return upsertSubscriptionsDto;
    }

    function countDevices(deviceUuid: UUID): Promise<number> {
      return dataSource
        .getRepository(NotificationDevice)
        .countBy({ device_uuid: deviceUuid });
    }

    it('should delete the device of a token that Firebase no longer knows', async () => {
      const deviceUuid = fakeUuid();
      const { cloudMessagingToken } = await subscribe(deviceUuid);
      const firebaseCache = new FakeCacheService();
      await firebaseCache.hSet(
        CacheRouter.getFirebaseOAuth2TokenCacheDir(),
        faker.string.alphanumeric(),
        faker.number.int({ min: 60, max: 3_600 }),
      );
      const networkService = {
        post: vi.fn().mockRejectedValue(
          new NetworkResponseError(
            new URL(faker.internet.url()),
            { status: 404 } as Response,
            {
              error: {
                code: 404,
                message: 'NotRegistered',
                status: 'NOT_FOUND',
                details: [
                  {
                    '@type':
                      'type.googleapis.com/google.firebase.fcm.v1.FcmError',
                    errorCode: 'UNREGISTERED',
                  },
                ],
              },
            },
          ),
        ),
      } as MockedObject<INetworkService>;
      const target = new NotificationsRepositoryV2(
        new FirebaseCloudMessagingApiService(
          networkService,
          { getOrThrow: vi.fn() } as MockedObject<IConfigurationService>,
          firebaseCache,
          {} as MockedObject<IJwtService>,
        ),
        mockLoggingService,
        postgresDatabaseService,
        mockConfigService,
        cacheService,
      );

      await target.enqueueNotification({
        token: cloudMessagingToken,
        deviceUuid,
        notification: {},
      });

      await expect(countDevices(deviceUuid)).resolves.toBe(0);
    });

    it('should keep a device that registered a new token before the old one was rejected', async () => {
      const deviceUuid = fakeUuid();
      const { cloudMessagingToken } = await subscribe(deviceUuid);
      vi.mocked(
        mockPushNotificationsApi.enqueueNotification,
      ).mockImplementationOnce(async () => {
        await subscribe(deviceUuid);
        throw new UnregisteredTokenError();
      });

      await notificationsRepositoryService.enqueueNotification({
        token: cloudMessagingToken,
        deviceUuid,
        notification: {},
      });

      await expect(countDevices(deviceUuid)).resolves.toBe(1);
    });

    it('should keep a device that gets a new token while the delete waits for it', async ({
      signal,
    }) => {
      const deviceUuid = fakeUuid();
      const { cloudMessagingToken } = await subscribe(deviceUuid);
      vi.mocked(
        mockPushNotificationsApi.enqueueNotification,
      ).mockRejectedValueOnce(new UnregisteredTokenError());
      const queryRunner = dataSource.createQueryRunner();
      let sending: Promise<unknown> | undefined;
      try {
        await queryRunner.connect();
        await queryRunner.startTransaction();
        await queryRunner.manager.update(
          NotificationDevice,
          { device_uuid: deviceUuid },
          { cloud_messaging_token: faker.string.alphanumeric(32) },
        );

        sending = notificationsRepositoryService.enqueueNotification({
          token: cloudMessagingToken,
          deviceUuid,
          notification: {},
        });
        await waitUntilBlockedBy({
          dataSource,
          holder: queryRunner,
          call: sending,
          signal,
        });
        await queryRunner.commitTransaction();
      } finally {
        if (queryRunner.isTransactionActive) {
          await queryRunner.rollbackTransaction();
        }
        await queryRunner.release();
        await sending;
      }

      await expect(countDevices(deviceUuid)).resolves.toBe(1);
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

      const [safe] = upsertSubscriptionsDto.safes;
      await cacheSubscribers([safe]);
      const getRepository = vi.spyOn(postgresDatabaseService, 'getRepository');
      const device = {
        deviceUuid: upsertSubscriptionsDto.deviceUuid,
        cloudMessagingToken: upsertSubscriptionsDto.cloudMessagingToken,
      };

      const subscribers =
        await notificationsRepositoryService.getSubscribersBySafe({
          chainId: safe.chainId,
          safeAddress: safe.address,
        });

      expect(subscribers).toHaveLength(2);
      expect(subscribers).toEqual(
        expect.arrayContaining([
          { ...device, subscriber: authPayload.signer_address },
          { ...device, subscriber: secondAuthPayload.signer_address },
        ]),
      );
      expect(getRepository).not.toHaveBeenCalled();
    });

    it('Should cache that a Safe has no subscribers', async () => {
      const [safe] = upsertSubscriptionsDtoBuilder().build().safes;
      await cacheSubscribers([safe]);
      const getRepository = vi.spyOn(postgresDatabaseService, 'getRepository');

      await expect(
        notificationsRepositoryService.getSubscribersBySafe({
          chainId: safe.chainId,
          safeAddress: safe.address,
        }),
      ).resolves.toEqual([]);
      expect(getRepository).not.toHaveBeenCalled();
    });

    it('Should not cache subscribers read before a subscription was committed', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      const [safe] = upsertSubscriptionsDto.safes;
      const args = { chainId: safe.chainId, safeAddress: safe.address };
      const fill = vi.spyOn(cacheService, 'hSetIfFresh');
      const resume = Promise.withResolvers<void>();
      fill.mockImplementationOnce(async (...fillArgs) => {
        await resume.promise;
        return cacheService.hSetIfFresh(...fillArgs);
      });
      const staleRead =
        notificationsRepositoryService.getSubscribersBySafe(args);
      await vi.waitFor(() => expect(fill).toHaveBeenCalledOnce());

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      resume.resolve();
      await expect(staleRead).resolves.toHaveLength(0);

      await expect(
        notificationsRepositoryService.getSubscribersBySafe(args),
      ).resolves.toHaveLength(1);
    });

    it('Should return the new token of a device for Safes it subscribed to before', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const previous = upsertSubscriptionsDtoBuilder()
        .with('safes', [
          upsertSubscriptionsDtoBuilder().build().safes[0],
          upsertSubscriptionsDtoBuilder().build().safes[0],
        ])
        .build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: previous,
      });
      await cacheSubscribers(previous.safes);
      const next = upsertSubscriptionsDtoBuilder()
        .with('deviceUuid', previous.deviceUuid)
        .build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: next,
      });

      for (const safe of previous.safes) {
        await expect(
          notificationsRepositoryService.getSubscribersBySafe({
            chainId: safe.chainId,
            safeAddress: safe.address,
          }),
        ).resolves.toEqual([
          expect.objectContaining({
            cloudMessagingToken: next.cloudMessagingToken,
          }),
        ]);
      }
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

  describe.each([
    'deleteSubscription',
    'deleteAllSubscriptions',
    'deleteDevice',
  ] as const)('%s and the cache', (method) => {
    let safe: ChainSafe;
    let remove: () => Promise<void>;

    beforeEach(async () => {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      const deviceUuid = upsertSubscriptionsDto.deviceUuid as UUID;
      [safe] = upsertSubscriptionsDto.safes;
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: new AuthPayload(siweAuthPayloadDtoBuilder().build()),
        upsertSubscriptionsDto,
      });
      const subscription = {
        deviceUuid,
        chainId: safe.chainId,
        safeAddress: safe.address,
      };
      remove = {
        deleteSubscription: () =>
          notificationsRepositoryService.deleteSubscription(subscription),
        deleteAllSubscriptions: () =>
          notificationsRepositoryService.deleteAllSubscriptions({
            subscriptions: [subscription],
          }),
        deleteDevice: () =>
          notificationsRepositoryService.deleteDevice(deviceUuid),
      }[method];
    });

    function countRows(): Promise<number> {
      return dataSource.getRepository(NotificationSubscription).countBy({
        chain_id: safe.chainId,
        safe_address: safe.address,
      });
    }

    it('should not cache subscribers read before the delete', async () => {
      const args = { chainId: safe.chainId, safeAddress: safe.address };
      // Forgets the clear of the setup, which would refuse the fill as well
      cacheService.clear();
      const resume = Promise.withResolvers<void>();
      const fill = vi.spyOn(cacheService, 'hSetIfFresh');
      fill.mockImplementationOnce(async (...fillArgs) => {
        await resume.promise;
        return cacheService.hSetIfFresh(...fillArgs);
      });
      const staleRead =
        notificationsRepositoryService.getSubscribersBySafe(args);
      await vi.waitFor(() => expect(fill).toHaveBeenCalledOnce());

      await remove();
      resume.resolve();
      await expect(staleRead).resolves.toHaveLength(1);

      await expect(
        notificationsRepositoryService.getSubscribersBySafe(args),
      ).resolves.toHaveLength(0);
    });

    it('should not cache subscribers read during the delete, even if the last clear fails', async () => {
      const args = { chainId: safe.chainId, safeAddress: safe.address };
      await cacheSubscribers([safe]);
      const deleteByKey = cacheService.deleteByKey.bind(cacheService);
      let hasRead = false;
      vi.spyOn(cacheService, 'deleteByKey').mockImplementation(
        async (...clearArgs) => {
          if (hasRead) {
            throw new Error(faker.lorem.sentence());
          }
          const deleted = await deleteByKey(...clearArgs);
          if (clearArgs[0] === getCacheDir(safe).key) {
            // A read from the same millisecond is refused in any case
            await setTimeout(5);
            await expect(
              notificationsRepositoryService.getSubscribersBySafe(args),
            ).resolves.toHaveLength(1);
            // After the clears of the other keys, which run at the same time
            setImmediate(() => (hasRead = true));
          }
          return deleted;
        },
      );

      await remove();

      expect(hasRead).toBe(true);
      await expect(
        notificationsRepositoryService.getSubscribersBySafe(args),
      ).resolves.toHaveLength(0);
    });

    it('should clear the key of the previous release before and after the delete', async () => {
      const rowsAtClear: Array<number> = [];
      const deleteByKey = cacheService.deleteByKey.bind(cacheService);
      vi.spyOn(cacheService, 'deleteByKey').mockImplementation(
        async (...clearArgs) => {
          if (clearArgs[0] === getPreviousReleaseKey(safe)) {
            rowsAtClear.push(await countRows());
          }
          return deleteByKey(...clearArgs);
        },
      );

      await remove();

      await vi.waitFor(() => expect(rowsAtClear).toEqual([1, 0]));
    });

    it('should try a clear that failed once more', async () => {
      await cacheSubscribers([safe]);
      vi.spyOn(cacheService, 'deleteByKey').mockRejectedValueOnce(
        new Error(faker.lorem.sentence()),
      );

      await remove();

      await expect(countRows()).resolves.toBe(0);
      await expect(getCachedSafes([safe])).resolves.toEqual([]);
    });

    it('should delete while the cache fails, and clear it once it works again', async () => {
      await cacheSubscribers([safe]);
      const deleteByKey = failToClear(safe, new Error(faker.lorem.sentence()));

      await remove();

      await expect(countRows()).resolves.toBe(0);
      await expect(getCachedSafes([safe])).resolves.toEqual([safe]);
      deleteByKey.mockRestore();
      await vi.waitFor(() =>
        expect(getCachedSafes([safe])).resolves.toEqual([]),
      );
    });

    it('should not cache subscribers whose query started before the delete', async () => {
      const args = { chainId: safe.chainId, safeAddress: safe.address };
      const repository = await postgresDatabaseService.getRepository(
        NotificationSubscription,
      );
      const hasRead = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const find = repository.find.bind(repository);
      const spy = vi
        .spyOn(postgresDatabaseService, 'getRepository')
        .mockResolvedValueOnce({
          find: async (options) => {
            const rows = await find(options);
            hasRead.resolve();
            await resume.promise;
            return rows;
          },
        } as typeof repository);
      const staleRead =
        notificationsRepositoryService.getSubscribersBySafe(args);
      await hasRead.promise;
      spy.mockRestore();

      await remove();
      await setTimeout(writeWindowMilliseconds + 10);
      resume.resolve();
      await expect(staleRead).resolves.toHaveLength(1);

      await expect(getCachedSafes([safe])).resolves.toEqual([]);
    });

    it('should clear when the commit is stored but not answered', async () => {
      const error = new Error(faker.lorem.sentence());
      const transaction = dataSource.transaction.bind(dataSource);
      vi.spyOn(postgresDatabaseService, 'transaction').mockImplementation(
        async (change) => {
          // As if the change took longer than the write window
          await cacheService.deleteByKey(getCacheDir(safe).key);
          await cacheSubscribers([safe]);
          await transaction(change);
          throw error;
        },
      );

      await expect(remove()).rejects.toThrow(error);

      await expect(getCachedSafes([safe])).resolves.toEqual([]);
    });

    it('should stop although the cache never answers', async () => {
      vi.spyOn(cacheService, 'deleteByKey').mockReturnValue(
        new Promise(() => {}),
      );
      await remove();

      await expect(
        notificationsRepositoryService.onApplicationShutdown(),
      ).resolves.toBeUndefined();
    });

    it('should clear a last time when the instance stops', async () => {
      await cacheSubscribers([safe]);
      const deleteByKey = failToClear(safe, new Error(faker.lorem.sentence()));
      await remove();
      deleteByKey.mockRestore();

      await notificationsRepositoryService.onApplicationShutdown();

      await expect(getCachedSafes([safe])).resolves.toEqual([]);
    });

    it('should delete if the cache never answers', async () => {
      vi.spyOn(cacheService, 'deleteByKey').mockReturnValue(
        new Promise(() => {}),
      );

      await remove();

      await expect(countRows()).resolves.toBe(0);
    });
  });

  describe.each(['deleteSubscription', 'deleteAllSubscriptions'] as const)(
    '%s without a subscription',
    (method) => {
      it('should leave the cached subscribers in place', async () => {
        const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
        const [safe] = upsertSubscriptionsDto.safes;
        await notificationsRepositoryService.upsertSubscriptions({
          authPayload: new AuthPayload(siweAuthPayloadDtoBuilder().build()),
          upsertSubscriptionsDto,
        });
        await cacheSubscribers([safe]);
        const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');
        const unknown = {
          deviceUuid: fakeUuid(),
          chainId: safe.chainId,
          safeAddress: safe.address,
        };

        await expect(
          {
            deleteSubscription: () =>
              notificationsRepositoryService.deleteSubscription(unknown),
            deleteAllSubscriptions: () =>
              notificationsRepositoryService.deleteAllSubscriptions({
                subscriptions: [unknown],
              }),
          }[method](),
        ).rejects.toThrow(new NotFoundException('No Subscription Found!'));

        await expect(getCachedSafes([safe])).resolves.toEqual([safe]);
        expect(deleteByKey).not.toHaveBeenCalled();
      });
    },
  );

  describe('upsertSubscriptions and the cache', () => {
    const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());

    it('should store a new token while the cache fails, and clear it once it works again', async () => {
      const previous = upsertSubscriptionsDtoBuilder().build();
      const [otherSafe] = previous.safes;
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: previous,
      });
      await cacheSubscribers([otherSafe]);
      const deleteByKey = failToClear(
        otherSafe,
        new Error(faker.lorem.sentence()),
      );
      const next = upsertSubscriptionsDtoBuilder()
        .with('deviceUuid', previous.deviceUuid)
        .build();

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: next,
      });
      deleteByKey.mockRestore();

      await vi.waitFor(() =>
        expect(
          notificationsRepositoryService.getSubscribersBySafe({
            chainId: otherSafe.chainId,
            safeAddress: otherSafe.address,
          }),
        ).resolves.toEqual([
          expect.objectContaining({
            cloudMessagingToken: next.cloudMessagingToken,
          }),
        ]),
      );
    });

    it('should not look up the Safes of a device without uuid', async () => {
      const find = vi.spyOn(Repository.prototype, 'find');

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: upsertSubscriptionsDtoBuilder()
          .with('deviceUuid', null)
          .build(),
      });

      expect(find).not.toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            push_notification_device: expect.objectContaining({
              device_uuid: expect.anything(),
            }),
          },
        }),
      );
    });

    it('should keep the other Safes of the device out of the cache before it stores a new token', async () => {
      const registered = upsertSubscriptionsDtoBuilder().build();
      const [otherSafe] = registered.safes;
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: registered,
      });
      const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: upsertSubscriptionsDtoBuilder()
          .with('deviceUuid', registered.deviceUuid)
          .build(),
      });

      expect(deleteByKey).toHaveBeenCalledWith(
        getCacheDir(otherSafe).key,
        writeWindowMilliseconds,
      );
    });

    it('should keep the requested Safes out of the cache before it subscribes to them', async () => {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');
      const transaction = vi.spyOn(postgresDatabaseService, 'transaction');

      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });

      const [changedAt] = transaction.mock.invocationCallOrder;
      const refusedBeforeChange = deleteByKey.mock.calls
        .filter(
          ([, refuseForMs], i) =>
            refuseForMs === writeWindowMilliseconds &&
            deleteByKey.mock.invocationCallOrder[i] < changedAt,
        )
        .map(([key]) => key);
      expect(refusedBeforeChange).toEqual(
        expect.arrayContaining(
          upsertSubscriptionsDto.safes.map((safe) => getCacheDir(safe).key),
        ),
      );
    });

    it('should register a device without Safes', async () => {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
        .with('safes', [])
        .build();
      const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');

      await expect(
        notificationsRepositoryService.upsertSubscriptions({
          authPayload,
          upsertSubscriptionsDto,
        }),
      ).resolves.toEqual({ deviceUuid: upsertSubscriptionsDto.deviceUuid });
      expect(deleteByKey).not.toHaveBeenCalled();
    });

    it('should clear the checksummed address', async () => {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto,
      });
      const [safe] = upsertSubscriptionsDtoBuilder().build().safes;
      await cacheSubscribers([safe]);

      // With the same token, so the addresses are those of the request
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: {
          ...upsertSubscriptionsDto,
          safes: [{ ...safe, address: safe.address.toLowerCase() as Address }],
        },
      });

      await expect(getCachedSafes([safe])).resolves.toEqual([]);
    });

    it.each([
      ['clear', 'a new', true],
      ['not clear', 'the same', false],
    ])(
      'should %s the other Safes of a device that registers %s token',
      async (_, __, isNewToken) => {
        const previous = upsertSubscriptionsDtoBuilder().build();
        await notificationsRepositoryService.upsertSubscriptions({
          authPayload,
          upsertSubscriptionsDto: previous,
        });
        const next = upsertSubscriptionsDtoBuilder()
          .with('deviceUuid', previous.deviceUuid)
          .with('deviceType', previous.deviceType)
          .build();
        if (!isNewToken) {
          next.cloudMessagingToken = previous.cloudMessagingToken;
        }
        await cacheSubscribers(previous.safes);

        await notificationsRepositoryService.upsertSubscriptions({
          authPayload,
          upsertSubscriptionsDto: next,
        });

        await expect(getCachedSafes(previous.safes)).resolves.toEqual(
          isNewToken ? [] : previous.safes,
        );
      },
    );

    it('should clear a Safe with several signers on the device once', async () => {
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
        .with('safes', [upsertSubscriptionsDtoBuilder().build().safes[0]])
        .build();
      for (const signer of [
        authPayload,
        new AuthPayload(siweAuthPayloadDtoBuilder().build()),
      ]) {
        await notificationsRepositoryService.upsertSubscriptions({
          authPayload: signer,
          upsertSubscriptionsDto,
        });
      }
      const [safe] = upsertSubscriptionsDto.safes;
      const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');

      await notificationsRepositoryService.deleteDevice(
        upsertSubscriptionsDto.deviceUuid as UUID,
      );

      const keys = [getCacheDir(safe).key, getPreviousReleaseKey(safe)];
      await vi.waitFor(() =>
        expect(deleteByKey.mock.calls).toEqual([
          ...keys.map((key) => [key, writeWindowMilliseconds]),
          ...keys.map((key) => [key]),
        ]),
      );
    });
  });

  describe.each([
    [
      'deleteDevice',
      ({ deviceUuid }: UpsertSubscriptionsDto): Promise<unknown> =>
        notificationsRepositoryService.deleteDevice(deviceUuid as UUID),
    ],
    [
      'upsertSubscriptions with a new token',
      ({ deviceUuid }: UpsertSubscriptionsDto): Promise<unknown> =>
        notificationsRepositoryService.upsertSubscriptions({
          authPayload: new AuthPayload(siweAuthPayloadDtoBuilder().build()),
          upsertSubscriptionsDto: upsertSubscriptionsDtoBuilder()
            .with('deviceUuid', deviceUuid)
            .build(),
        }),
    ],
  ])('%s', (_, change) => {
    it('should clear a Safe that is added to the device at the same moment', async ({
      signal,
    }) => {
      const registered = upsertSubscriptionsDtoBuilder().build();
      const [added] = upsertSubscriptionsDtoBuilder().build().safes;
      await notificationsRepositoryService.upsertSubscriptions({
        authPayload: new AuthPayload(siweAuthPayloadDtoBuilder().build()),
        upsertSubscriptionsDto: registered,
      });
      const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');
      const queryRunner = dataSource.createQueryRunner();
      let changing: Promise<unknown> | undefined;
      try {
        await queryRunner.connect();
        await queryRunner.startTransaction();
        const device = await queryRunner.manager.findOneOrFail(
          NotificationDevice,
          {
            where: { device_uuid: registered.deviceUuid as UUID },
            lock: { mode: 'pessimistic_write' },
          },
        );
        await queryRunner.manager.insert(NotificationSubscription, {
          chain_id: added.chainId,
          safe_address: added.address,
          signer_address: null,
          push_notification_device: device,
        });

        changing = change(registered);
        await waitUntilBlockedBy({
          dataSource,
          holder: queryRunner,
          call: changing,
          signal,
        });
        await queryRunner.commitTransaction();
      } finally {
        if (queryRunner.isTransactionActive) {
          await queryRunner.rollbackTransaction();
        }
        await queryRunner.release();
        await changing;
      }

      expect(deleteByKey).toHaveBeenCalledWith(getCacheDir(added).key);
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

      const safes = upsertSubscriptionsDto.safes;
      await cacheSubscribers(safes);

      const cacheResult = await getCachedSafes(safes);

      for (const safe of upsertSubscriptionsDto.safes) {
        await notificationsRepositoryService.deleteSubscription({
          deviceUuid: upsertSubscriptionsDto.deviceUuid as UUID,
          chainId: safe.chainId,
          safeAddress: safe.address,
        });
      }

      const cacheResultAfterRemoval = await getCachedSafes(safes);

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

      const safes = upsertSubscriptionsDto.safes;
      await cacheSubscribers(safes);

      const cacheResult = await getCachedSafes(safes);

      await notificationsRepositoryService.deleteDevice(
        upsertSubscriptionsDto.deviceUuid as UUID,
      );

      const cacheResultAfterRemoval = await getCachedSafes(safes);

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

      const safes = upsertSubscriptionsDto.safes;
      await cacheSubscribers(safes);

      const cacheResult = await getCachedSafes(safes);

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

      const cacheResultAfterDeletion = await getCachedSafes(safes);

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
