// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import {
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { IsNull } from 'typeorm';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import { mockEntityManager } from '#/datasources/db/v2/__tests__/entity-manager.mock';
import { mockPostgresDatabaseService } from '#/datasources/db/v2/__tests__/postgresql-database.service.mock';
import { mockRepository } from '#/datasources/db/v2/__tests__/repository.mock';
import { UnregisteredTokenError } from '#/datasources/push-notifications-api/entities/unregistered-token.error';
import type { IPushNotificationsApi } from '#/domain/interfaces/push-notifications-api.interface';
import { type ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { notificationSubscriptionBuilder } from '#/modules/notifications/datasources/entities/__tests__/notification-subscription.entity.db.builder';
import { notificationTypeBuilder } from '#/modules/notifications/datasources/entities/__tests__/notification-type.entity.db.builder';
import { NotificationDevice } from '#/modules/notifications/datasources/entities/notification-devices.entity.db';
import { NotificationSubscription } from '#/modules/notifications/datasources/entities/notification-subscription.entity.db';
import type { NotificationType } from '#/modules/notifications/datasources/entities/notification-type.entity.db';
import { deleteAllSubscriptionsDtoBuilder } from '#/modules/notifications/domain/v2/entities/__tests__/delete-all-subscriptions.dto.builder';
import { NotificationsRepositoryV2 } from '#/modules/notifications/domain/v2/notifications.repository';
import { upsertSubscriptionsDtoBuilder } from '#/modules/notifications/routes/v2/entities/__tests__/upsert-subscriptions.dto.builder';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

describe('NotificationsRepositoryV2', () => {
  let notificationsRepository: NotificationsRepositoryV2;
  const notificationTypeRepository = { ...mockRepository };
  const notificationSubscriptionRepository = { ...mockRepository };
  const notificationSubscriptionsRepository = { ...mockRepository };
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
    getOrThrow: vi.fn(),
  } as MockedObject<ConfigService>;

  let cacheService: FakeCacheService;
  const settings: Record<string, number> = {
    'pushNotifications.getSubscribersBySafeTtlMilliseconds': faker.number.int({
      min: 1_000,
      max: 100_000,
    }),
    'pushNotifications.clearSubscribersWaitMilliseconds': 100,
    // No clear is repeated or given up while a test runs
    'pushNotifications.clearSubscribersRetryDelayMilliseconds': 60_000,
    'pushNotifications.clearSubscribersGiveUpAfterMilliseconds': 900_000,
    'pushNotifications.subscriberWriteWindowMilliseconds': faker.number.int({
      min: 1,
      max: 100,
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    cacheService = new FakeCacheService();
    notificationSubscriptionsRepository.find.mockResolvedValue([]);
    mockPostgresDatabaseService.getRepository.mockResolvedValue(
      notificationSubscriptionsRepository,
    );
    mockConfigService.getOrThrow.mockImplementation(
      (key: string) => settings[key],
    );
    notificationsRepository = new NotificationsRepositoryV2(
      mockPushNotificationsApi,
      mockLoggingService,
      mockPostgresDatabaseService,
      mockConfigService,
      cacheService,
    );
  });

  describe('enqueueNotification()', () => {
    const args = {
      token: faker.string.alphanumeric(32),
      deviceUuid: fakeUuid(),
      notification: {},
    };

    beforeEach(() => {
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );
    });

    it('Should return true if the notification was sent', async () => {
      await expect(
        notificationsRepository.enqueueNotification(args),
      ).resolves.toBe(true);

      expect(mockEntityManager.findOne).not.toHaveBeenCalled();
    });

    it('Should delete the device only if it still has the unregistered token', async () => {
      vi.mocked(
        mockPushNotificationsApi.enqueueNotification,
      ).mockRejectedValueOnce(new UnregisteredTokenError());
      mockEntityManager.findOne.mockResolvedValue({ id: 1 });

      await expect(
        notificationsRepository.enqueueNotification(args),
      ).resolves.toBe(false);

      expect(mockEntityManager.findOne).toHaveBeenCalledExactlyOnceWith(
        NotificationDevice,
        expect.objectContaining({
          where: {
            device_uuid: args.deviceUuid,
            cloud_messaging_token: args.token,
          },
        }),
      );
      expect(mockEntityManager.delete).toHaveBeenCalledExactlyOnceWith(
        NotificationDevice,
        { id: 1 },
      );
      expect(mockLoggingService.info).toHaveBeenCalledExactlyOnceWith(
        `Deleted device due to stale token ${args.deviceUuid}`,
      );
    });

    it('Should not log an error if the device is gone or has a new token', async () => {
      vi.mocked(
        mockPushNotificationsApi.enqueueNotification,
      ).mockRejectedValueOnce(new UnregisteredTokenError());
      mockEntityManager.findOne.mockResolvedValue(null);

      await notificationsRepository.enqueueNotification(args);

      expect(mockEntityManager.delete).not.toHaveBeenCalled();
      expect(mockLoggingService.info).not.toHaveBeenCalled();
      expect(mockLoggingService.error).not.toHaveBeenCalled();
    });

    it('Should log if the device cannot be deleted', async () => {
      const error = new Error(faker.lorem.sentence());
      vi.mocked(
        mockPushNotificationsApi.enqueueNotification,
      ).mockRejectedValueOnce(new UnregisteredTokenError());
      mockEntityManager.findOne.mockRejectedValueOnce(error);

      await notificationsRepository.enqueueNotification(args);

      expect(mockLoggingService.error).toHaveBeenCalledExactlyOnceWith(
        `Failed to delete device with stale token ${args.deviceUuid}: ${error.message}`,
      );
    });

    it('Should fail and keep the device for any other error', async () => {
      const error = new Error(faker.lorem.sentence());
      vi.mocked(
        mockPushNotificationsApi.enqueueNotification,
      ).mockRejectedValueOnce(error);

      await expect(
        notificationsRepository.enqueueNotification(args),
      ).rejects.toThrow(
        new UnprocessableEntityException(
          `Failed to enqueue notification, ${error}`,
        ),
      );

      expect(mockEntityManager.findOne).not.toHaveBeenCalled();
    });
  });

  describe('upsertSubscription()', () => {
    const deviceId = 1;
    beforeEach(() => {
      mockEntityManager.upsert.mockResolvedValue({
        identifiers: [
          {
            id: deviceId,
          },
        ],
        generatedMaps: [
          {
            id: deviceId,
          },
        ],
        raw: [],
      });
      mockEntityManager.findOneOrFail.mockResolvedValue({
        id: deviceId,
      });
    });

    it('Should insert a new device when upserting a subscription', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      const mockNotificationTypes = Array.from({ length: 4 }, () =>
        notificationTypeBuilder().build(),
      );
      const mockSubscriptions = Array.from({ length: 4 }, () =>
        notificationSubscriptionBuilder().build(),
      );
      mockEntityManager.find.mockResolvedValue(mockNotificationTypes);
      notificationSubscriptionRepository.find.mockResolvedValue(
        mockSubscriptions,
      );
      mockPostgresDatabaseService.getRepository.mockResolvedValue(
        notificationTypeRepository,
      );

      await notificationsRepository.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: upsertSubscriptionsDto,
      });

      expect(mockPostgresDatabaseService.transaction).toHaveBeenCalledTimes(1);
      expect(mockEntityManager.upsert).toHaveBeenNthCalledWith(
        1,
        NotificationDevice,
        {
          device_uuid: upsertSubscriptionsDto.deviceUuid,
          device_type: upsertSubscriptionsDto.deviceType,
          cloud_messaging_token: upsertSubscriptionsDto.cloudMessagingToken,
        },
        {
          conflictPaths: ['device_uuid'],
          skipUpdateIfNoValuesChanged: true,
        },
      );
    });

    it('Should delete previous subscriptions when upserting a new one', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
      const mockNotificationTypes = Array.from({ length: 4 }, () =>
        notificationTypeBuilder().build(),
      );
      mockEntityManager.find.mockResolvedValue(mockNotificationTypes);

      await notificationsRepository.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: upsertSubscriptionsDto,
      });

      expect(mockPostgresDatabaseService.transaction).toHaveBeenCalledTimes(1);
      expect(
        mockEntityManager.createQueryBuilder().delete().from,
      ).toHaveBeenNthCalledWith(1, NotificationSubscription);
      for (const [index, safe] of upsertSubscriptionsDto.safes.entries()) {
        const nthTime = index + 1; // Index is zero based for that reason we need to add 1 to it
        expect(
          mockEntityManager
            .createQueryBuilder()
            .delete()
            .from(NotificationSubscription).where,
        ).toHaveBeenNthCalledWith(
          nthTime,
          `chain_id = :chainId
          AND safe_address = :safeAddress
          AND push_notification_device.id = :deviceId
          AND (
            signer_address = :signerAddress OR signer_address IS NULL
          )`,
          {
            chainId: safe.chainId,
            safeAddress: safe.address,
            deviceId: deviceId,
            signerAddress: authPayload.signer_address ?? null,
          },
        );
      }
    });

    it('Should insert the subscription object when upserting a new subscription', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepository.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: upsertSubscriptionsDto,
      });

      const subscriptionsToInsert: Array<Partial<NotificationSubscription>> =
        [];
      for (const safe of upsertSubscriptionsDto.safes) {
        const device = new NotificationDevice();
        device.id = deviceId;
        subscriptionsToInsert.push({
          chain_id: safe.chainId,
          safe_address: safe.address,
          signer_address: authPayload.signer_address ?? null,
          push_notification_device: device,
        });
      }

      expect(mockPostgresDatabaseService.transaction).toHaveBeenCalledTimes(1);
      expect(mockEntityManager.upsert).toHaveBeenNthCalledWith(
        2,
        NotificationSubscription,
        subscriptionsToInsert,
        {
          conflictPaths: [
            'chain_id',
            'safe_address',
            'signer_address',
            'push_notification_device',
          ],
          skipUpdateIfNoValuesChanged: true,
        },
      );
    });

    it('Should insert the notification subscription type object when upserting a new subscription', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

      await notificationsRepository.upsertSubscriptions({
        authPayload,
        upsertSubscriptionsDto: upsertSubscriptionsDto,
      });

      const subscriptionsToInsert: Array<Partial<NotificationSubscription>> =
        [];
      for (const safe of upsertSubscriptionsDto.safes) {
        const device = new NotificationDevice();
        device.id = deviceId;
        subscriptionsToInsert.push({
          chain_id: safe.chainId,
          safe_address: safe.address,
          signer_address: authPayload.signer_address ?? null,
          push_notification_device: device,
        });
      }

      expect(mockPostgresDatabaseService.transaction).toHaveBeenCalledTimes(1);
      expect(mockEntityManager.upsert).toHaveBeenCalledTimes(3);
      // @TODO expect(mockEntityManager.upsert).toHaveBeenCalledWith();
    });
  });

  describe('getSafeSubscription()', () => {
    it('Should return a notification type', async () => {
      const mockNotificationTypes = Array.from({ length: 4 }, () =>
        notificationTypeBuilder().build(),
      );
      notificationTypeRepository.find.mockResolvedValue(mockNotificationTypes);
      mockPostgresDatabaseService.getRepository.mockResolvedValue(
        notificationTypeRepository,
      );

      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);

      const args = {
        authPayload: authPayload,
        deviceUuid: fakeUuid(),
        chainId: authPayload.chain_id as string,
        safeAddress: faker.string.hexadecimal({ length: 32 }) as Address,
      };

      const result = await notificationsRepository.getSafeSubscription(args);

      expect(notificationTypeRepository.find).toHaveBeenCalledWith({
        select: { name: true },
        where: {
          notification_subscription_notification_type: {
            notification_subscription: {
              push_notification_device: { device_uuid: args.deviceUuid },
              chain_id: args.chainId,
              safe_address: args.safeAddress,
              signer_address: args.authPayload.signer_address,
            },
          },
        },
      });
      expect(result).toEqual(mockNotificationTypes);
    });

    it('Should throw UnauthorizedException if signer_address is not passed', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', '' as Address)
        .build();
      const authPayload = new AuthPayload(authPayloadDto);

      const args = {
        authPayload,
        deviceUuid: fakeUuid(),
        chainId: authPayload.chain_id as string,
        safeAddress: faker.string.hexadecimal({
          length: 32,
        }) as Address,
      };
      const result = notificationsRepository.getSafeSubscription(args);

      await expect(result).rejects.toThrow(UnauthorizedException);
    });

    it('Should return an empty array if there is no notification type for safe', async () => {
      const mockNotificationTypes: Array<NotificationType> = [];
      notificationTypeRepository.find.mockResolvedValue(mockNotificationTypes);
      mockPostgresDatabaseService.getRepository.mockResolvedValue(
        notificationTypeRepository,
      );

      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);

      const args = {
        authPayload: authPayload,
        deviceUuid: fakeUuid(),
        chainId: authPayload.chain_id as string,
        safeAddress: faker.string.hexadecimal({
          length: 32,
        }) as Address,
      };
      const result = await notificationsRepository.getSafeSubscription(args);

      expect(notificationTypeRepository.find).toHaveBeenCalledWith({
        select: { name: true },
        where: {
          notification_subscription_notification_type: {
            notification_subscription: {
              push_notification_device: { device_uuid: args.deviceUuid },
              chain_id: args.chainId,
              safe_address: args.safeAddress,
              signer_address: args.authPayload.signer_address,
            },
          },
        },
      });
      expect(result).toEqual(mockNotificationTypes);
    });
  });

  describe('getSubscribersBySafe()', () => {
    it('Should successfully return subscribers by safe', async () => {
      const mockSubscribers = Array.from(
        { length: 5 },
        (): NotificationSubscription =>
          notificationSubscriptionBuilder().build(),
      );
      notificationSubscriptionsRepository.find.mockResolvedValue(
        mockSubscribers,
      );
      mockPostgresDatabaseService.getRepository.mockResolvedValue(
        notificationSubscriptionsRepository,
      );

      const result = await notificationsRepository.getSubscribersBySafe({
        chainId: faker.number.int({ min: 1, max: 100 }).toString(),
        safeAddress: faker.string.hexadecimal({ length: 32 }) as Address,
      });

      const output = mockSubscribers.map(
        (subscription: NotificationSubscription) => {
          return {
            subscriber: subscription.signer_address,
            deviceUuid: subscription.push_notification_device.device_uuid,
            cloudMessagingToken:
              subscription.push_notification_device.cloud_messaging_token,
          };
        },
      );

      expect(result).toEqual(output);
    });

    it('Should return empty when there is no subscribers for safe', async () => {
      notificationSubscriptionsRepository.find.mockResolvedValue([]);
      mockPostgresDatabaseService.getRepository.mockResolvedValue(
        notificationSubscriptionsRepository,
      );

      const result = await notificationsRepository.getSubscribersBySafe({
        chainId: faker.number.int({ min: 1, max: 100 }).toString(),
        safeAddress: faker.string.hexadecimal({ length: 32 }) as Address,
      });

      expect(result).toEqual([]);
    });

    it('Should cache the subscribers for the configured time', async () => {
      const safe = {
        chainId: faker.string.numeric(),
        safeAddress: getAddress(faker.finance.ethereumAddress()),
      };
      notificationSubscriptionsRepository.find.mockResolvedValue([]);
      mockPostgresDatabaseService.getRepository.mockResolvedValue(
        notificationSubscriptionsRepository,
      );
      const hSetIfFresh = vi.spyOn(cacheService, 'hSetIfFresh');

      await notificationsRepository.getSubscribersBySafe(safe);

      expect(hSetIfFresh).toHaveBeenCalledExactlyOnceWith(
        CacheRouter.getNotificationSubscribersCacheDir(safe),
        '[]',
        settings['pushNotifications.getSubscribersBySafeTtlMilliseconds'] /
          1_000,
        expect.any(Number),
      );
    });

    it('Should read the database if the cached entry has another shape', async () => {
      const mockSubscriber = notificationSubscriptionBuilder().build();
      notificationSubscriptionsRepository.find.mockResolvedValue([
        mockSubscriber,
      ]);
      mockPostgresDatabaseService.getRepository.mockResolvedValue(
        notificationSubscriptionsRepository,
      );
      vi.spyOn(cacheService, 'hGet').mockResolvedValue(
        JSON.stringify([{ deviceUuid: faker.string.uuid() }]),
      );

      const result = await notificationsRepository.getSubscribersBySafe({
        chainId: mockSubscriber.chain_id,
        safeAddress: mockSubscriber.safe_address,
      });

      expect(result).toEqual([
        expect.objectContaining({ subscriber: mockSubscriber.signer_address }),
      ]);
    });

    it('Should read the database if the cache fails', async () => {
      const mockSubscriber = notificationSubscriptionBuilder().build();
      notificationSubscriptionsRepository.find.mockResolvedValue([
        mockSubscriber,
      ]);
      mockPostgresDatabaseService.getRepository.mockResolvedValue(
        notificationSubscriptionsRepository,
      );
      const error = new Error(faker.lorem.sentence());
      vi.spyOn(cacheService, 'hGet').mockRejectedValue(error);
      vi.spyOn(cacheService, 'hSetIfFresh').mockRejectedValue(error);

      const result = await notificationsRepository.getSubscribersBySafe({
        chainId: mockSubscriber.chain_id,
        safeAddress: mockSubscriber.safe_address,
      });

      expect(result).toHaveLength(1);
    });
  });

  describe('deleteSubscription()', () => {
    it('Should remove a subscription successfully', async () => {
      const mockNotificationSubscription =
        notificationSubscriptionBuilder().build();

      notificationSubscriptionRepository.findOne.mockResolvedValue(
        mockNotificationSubscription,
      );

      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionRepository,
      );

      const args = {
        deviceUuid: fakeUuid(),
        chainId: faker.number.int({ min: 0 }).toString(),
        safeAddress: getAddress(faker.finance.ethereumAddress()),
      };

      await notificationsRepository.deleteSubscription(args);

      expect(notificationSubscriptionRepository.findOne).toHaveBeenCalledTimes(
        1,
      );
      expect(notificationSubscriptionRepository.findOne).toHaveBeenCalledWith({
        where: {
          chain_id: args.chainId,
          safe_address: args.safeAddress,
          push_notification_device: {
            device_uuid: args.deviceUuid,
          },
        },
      });
      expect(notificationSubscriptionRepository.remove).toHaveBeenCalledTimes(
        1,
      );
      expect(notificationSubscriptionRepository.remove).toHaveBeenCalledWith(
        mockNotificationSubscription,
      );
    });

    it('Should not call remove if no subscription is found', async () => {
      notificationSubscriptionRepository.findOne.mockResolvedValue(null);
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionRepository,
      );

      const args = {
        deviceUuid: fakeUuid(),
        chainId: faker.number.int({ min: 0 }).toString(),
        safeAddress: getAddress(faker.finance.ethereumAddress()),
      };

      const result = notificationsRepository.deleteSubscription(args);

      await expect(result).rejects.toThrow();
      expect(notificationSubscriptionRepository.findOne).toHaveBeenCalledTimes(
        1,
      );
      expect(notificationSubscriptionRepository.findOne).toHaveBeenCalledWith({
        where: {
          chain_id: args.chainId,
          safe_address: args.safeAddress,
          push_notification_device: {
            device_uuid: args.deviceUuid,
          },
        },
      });
      expect(notificationSubscriptionRepository.remove).not.toHaveBeenCalled();
    });

    it('Should throw NotFoundException if no subscription is found', async () => {
      notificationSubscriptionRepository.findOne.mockResolvedValue(null);
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionRepository,
      );

      const args = {
        deviceUuid: fakeUuid(),
        chainId: faker.number.int({ min: 0 }).toString(),
        safeAddress: getAddress(faker.finance.ethereumAddress()),
      };

      const result = notificationsRepository.deleteSubscription(args);

      await expect(result).rejects.toThrow(
        new NotFoundException('No Subscription Found!'),
      );
      expect(notificationSubscriptionRepository.findOne).toHaveBeenCalledTimes(
        1,
      );
      expect(notificationSubscriptionRepository.findOne).toHaveBeenCalledWith({
        where: {
          chain_id: args.chainId,
          safe_address: args.safeAddress,
          push_notification_device: {
            device_uuid: args.deviceUuid,
          },
        },
      });
    });
  });

  describe('deleteDevice()', () => {
    beforeEach(() => {
      notificationSubscriptionsRepository.find.mockResolvedValue([]);
      mockPostgresDatabaseService.getRepository.mockResolvedValue(
        notificationSubscriptionsRepository,
      );
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );
    });

    it('Should delete a device successfully', async () => {
      const deviceId = faker.number.int({ min: 1 });
      mockEntityManager.findOne.mockResolvedValue({ id: deviceId });
      const deviceUuid = fakeUuid();

      await notificationsRepository.deleteDevice(deviceUuid);

      expect(mockEntityManager.findOne).toHaveBeenCalledExactlyOnceWith(
        NotificationDevice,
        expect.objectContaining({ where: { device_uuid: deviceUuid } }),
      );

      expect(mockEntityManager.delete).toHaveBeenCalledExactlyOnceWith(
        NotificationDevice,
        { id: deviceId },
      );
    });

    it('Should throw if a device uuid does not exist', async () => {
      mockEntityManager.findOne.mockResolvedValue(null);

      await expect(
        notificationsRepository.deleteDevice(fakeUuid()),
      ).rejects.toThrow(new NotFoundException('No Device Found!'));

      expect(mockEntityManager.delete).not.toHaveBeenCalled();
    });
  });

  describe('onApplicationShutdown()', () => {
    beforeEach(() => {
      mockEntityManager.findOne.mockResolvedValue({ id: 1 });
      notificationSubscriptionsRepository.find.mockResolvedValue([
        notificationSubscriptionBuilder().build(),
      ]);
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );
      mockPostgresDatabaseService.getRepository.mockResolvedValue(
        notificationSubscriptionsRepository,
      );
    });

    it.each([
      ['fails', (): Promise<number> => Promise.reject(new Error())],
      ['never answers', (): Promise<number> => new Promise(() => {})],
    ])(
      'Should stop and log what is left if the cache %s',
      async (_, deleteByKey) => {
        vi.spyOn(cacheService, 'deleteByKey').mockImplementation(deleteByKey);
        await notificationsRepository.deleteDevice(fakeUuid());

        await notificationsRepository.onApplicationShutdown();

        expect(mockLoggingService.warn).toHaveBeenCalledExactlyOnceWith(
          'Stopping with 2 subscriber cache keys that could not be cleared',
        );
      },
    );

    it('Should log nothing if all is cleared', async () => {
      await notificationsRepository.deleteDevice(fakeUuid());

      await notificationsRepository.onApplicationShutdown();

      expect(mockLoggingService.warn).not.toHaveBeenCalled();
    });
  });

  describe('a clear that keeps failing', () => {
    const minimumMilliseconds = faker.number.int({ min: 10_000, max: 60_000 });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      ['the configured time', 1, minimumMilliseconds],
      [
        'twice the cache time if that is longer',
        minimumMilliseconds,
        minimumMilliseconds * 2,
      ],
    ])('Should be given up after %s', async (_, cacheTime, giveUpAfter) => {
      const settings: Record<string, number> = {
        'pushNotifications.getSubscribersBySafeTtlMilliseconds': cacheTime,
        'pushNotifications.clearSubscribersGiveUpAfterMilliseconds':
          minimumMilliseconds,
        'pushNotifications.clearSubscribersRetryDelayMilliseconds': 1,
        'pushNotifications.clearSubscribersWaitMilliseconds': 1,
        'pushNotifications.subscriberWriteWindowMilliseconds': 1,
      };
      mockConfigService.getOrThrow.mockImplementation(
        (key: string) => settings[key],
      );
      // Its own, as the clears that other tests left open also log
      const loggingService = {
        warn: vi.fn(),
      } as MockedObject<ILoggingService>;
      const repository = new NotificationsRepositoryV2(
        mockPushNotificationsApi,
        loggingService,
        mockPostgresDatabaseService,
        mockConfigService,
        cacheService,
      );
      const deleteByKey = vi
        .spyOn(cacheService, 'deleteByKey')
        .mockRejectedValue(new Error(faker.lorem.sentence()));
      const subscription = notificationSubscriptionBuilder().build();
      mockEntityManager.findOne.mockResolvedValue({ id: 1 });
      notificationSubscriptionsRepository.find.mockResolvedValue([
        subscription,
      ]);
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );
      const start = Date.now();
      await repository.deleteDevice(fakeUuid());

      // `waitFor` moves the clock on while it polls
      vi.setSystemTime(start + giveUpAfter - 5_000);
      const tries = deleteByKey.mock.calls.length;
      await vi.waitFor(() =>
        expect(deleteByKey.mock.calls.length).toBeGreaterThan(tries + 2),
      );
      expect(loggingService.warn).not.toHaveBeenCalled();

      vi.setSystemTime(start + giveUpAfter);
      await vi.waitFor(() =>
        expect(loggingService.warn).toHaveBeenCalledTimes(2),
      );
    });
  });

  describe('deleteAllSubscriptions()', () => {
    it('Should delete all subscriptions successfully', async () => {
      const mockSubscriptions = Array.from({ length: 3 }, () =>
        notificationSubscriptionBuilder().build(),
      );
      const deleteAllSubscriptionsDto = [
        {
          chainId: faker.string.numeric(),
          deviceUuid: fakeUuid(),
          safeAddress: getAddress(faker.finance.ethereumAddress()),
        },
        {
          chainId: faker.string.numeric(),
          deviceUuid: fakeUuid(),
          safeAddress: getAddress(faker.finance.ethereumAddress()),
        },
        {
          chainId: faker.string.numeric(),
          deviceUuid: fakeUuid(),
          safeAddress: getAddress(faker.finance.ethereumAddress()),
        },
      ];

      notificationSubscriptionsRepository.find.mockResolvedValue(
        mockSubscriptions,
      );
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );

      const args = {
        subscriptions: deleteAllSubscriptionsDto,
      };

      await notificationsRepository.deleteAllSubscriptions(args);

      expect(notificationSubscriptionsRepository.find).toHaveBeenCalledWith({
        where: deleteAllSubscriptionsDto.map((subscription) => ({
          chain_id: subscription.chainId,
          safe_address: subscription.safeAddress,
          push_notification_device: {
            device_uuid: subscription.deviceUuid,
          },
        })),
      });
      expect(notificationSubscriptionsRepository.remove).toHaveBeenCalledTimes(
        1,
      );
      expect(notificationSubscriptionsRepository.remove).toHaveBeenCalledWith(
        mockSubscriptions,
      );
    });

    it('Should throw NotFoundException if no subscriptions are found', async () => {
      const deleteAllSubscriptionsDto = [
        {
          chainId: faker.string.numeric(),
          deviceUuid: fakeUuid(),
          safeAddress: getAddress(faker.finance.ethereumAddress()),
        },
      ];

      notificationSubscriptionsRepository.find.mockResolvedValue([]);
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );

      const args = {
        subscriptions: deleteAllSubscriptionsDto,
      };

      const result = notificationsRepository.deleteAllSubscriptions(args);

      await expect(result).rejects.toThrow(
        new NotFoundException('No Subscription Found!'),
      );
      expect(notificationSubscriptionsRepository.remove).not.toHaveBeenCalled();
    });

    it('Should clear the cache before and after deletion', async () => {
      const mockSubscriptions = Array.from({ length: 2 }, () =>
        notificationSubscriptionBuilder().build(),
      );
      const deleteAllSubscriptionsDto = [
        {
          chainId: faker.string.numeric(),
          deviceUuid: fakeUuid(),
          safeAddress: getAddress(faker.finance.ethereumAddress()),
        },
        {
          chainId: faker.string.numeric(),
          deviceUuid: fakeUuid(),
          safeAddress: getAddress(faker.finance.ethereumAddress()),
        },
      ];

      notificationSubscriptionsRepository.find.mockResolvedValue(
        mockSubscriptions,
      );
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );

      const args = {
        subscriptions: deleteAllSubscriptionsDto,
      };

      const deleteByKey = vi.spyOn(cacheService, 'deleteByKey');

      await notificationsRepository.deleteAllSubscriptions(args);

      for (const subscription of mockSubscriptions) {
        const key = CacheRouter.getNotificationSubscribersCacheKey({
          chainId: subscription.chain_id,
          safeAddress: subscription.safe_address,
        });
        expect(deleteByKey).toHaveBeenCalledWith(
          key,
          settings['pushNotifications.subscriberWriteWindowMilliseconds'],
        );
        expect(deleteByKey).toHaveBeenCalledWith(key);
      }
    });

    it('Should handle empty subscriptions array', async () => {
      const args = {
        subscriptions: [],
      };

      notificationSubscriptionsRepository.find.mockResolvedValue([]);
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );

      const result = notificationsRepository.deleteAllSubscriptions(args);

      await expect(result).rejects.toThrow(
        new NotFoundException('No Subscription Found!'),
      );
      expect(notificationSubscriptionsRepository.find).toHaveBeenCalledWith({
        where: [],
      });
    });

    it('Should include signerAddress in where conditions when provided', async () => {
      const signerAddress = getAddress(faker.finance.ethereumAddress());
      const deleteAllSubscriptionsDto = deleteAllSubscriptionsDtoBuilder()
        .with('subscriptions', [
          {
            chainId: faker.string.numeric(),
            deviceUuid: fakeUuid(),
            safeAddress: getAddress(faker.finance.ethereumAddress()),
            signerAddress,
          },
        ])
        .build().subscriptions;

      const mockSubscriptions = [notificationSubscriptionBuilder().build()];
      notificationSubscriptionsRepository.find.mockResolvedValue(
        mockSubscriptions,
      );
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );

      const args = {
        subscriptions: deleteAllSubscriptionsDto,
      };

      await notificationsRepository.deleteAllSubscriptions(args);

      expect(notificationSubscriptionsRepository.find).toHaveBeenCalledWith({
        where: [
          {
            chain_id: deleteAllSubscriptionsDto[0].chainId,
            safe_address: deleteAllSubscriptionsDto[0].safeAddress,
            push_notification_device: {
              device_uuid: deleteAllSubscriptionsDto[0].deviceUuid,
            },
            signer_address: signerAddress,
          },
        ],
      });
    });

    it('Should not include signerAddress in where conditions when not provided', async () => {
      const deleteAllSubscriptionsDto = deleteAllSubscriptionsDtoBuilder()
        .with('subscriptions', [
          {
            chainId: faker.string.numeric(),
            deviceUuid: fakeUuid(),
            safeAddress: getAddress(faker.finance.ethereumAddress()),
          },
        ])
        .build().subscriptions;

      const mockSubscriptions = [notificationSubscriptionBuilder().build()];
      notificationSubscriptionsRepository.find.mockResolvedValue(
        mockSubscriptions,
      );
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );

      const args = {
        subscriptions: deleteAllSubscriptionsDto,
      };

      await notificationsRepository.deleteAllSubscriptions(args);

      expect(notificationSubscriptionsRepository.find).toHaveBeenCalledWith({
        where: [
          {
            chain_id: deleteAllSubscriptionsDto[0].chainId,
            safe_address: deleteAllSubscriptionsDto[0].safeAddress,
            push_notification_device: {
              device_uuid: deleteAllSubscriptionsDto[0].deviceUuid,
            },
          },
        ],
      });
    });

    it('Should include signer_address: null in where conditions when signerAddress is explicitly null', async () => {
      const deleteAllSubscriptionsDto = deleteAllSubscriptionsDtoBuilder()
        .with('subscriptions', [
          {
            chainId: faker.string.numeric(),
            deviceUuid: fakeUuid(),
            safeAddress: getAddress(faker.finance.ethereumAddress()),
            signerAddress: null,
          },
        ])
        .build().subscriptions;

      const mockSubscriptions = [notificationSubscriptionBuilder().build()];
      notificationSubscriptionsRepository.find.mockResolvedValue(
        mockSubscriptions,
      );
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );

      const args = {
        subscriptions: deleteAllSubscriptionsDto,
      };

      await notificationsRepository.deleteAllSubscriptions(args);

      expect(notificationSubscriptionsRepository.find).toHaveBeenCalledWith({
        where: [
          {
            chain_id: deleteAllSubscriptionsDto[0].chainId,
            safe_address: deleteAllSubscriptionsDto[0].safeAddress,
            push_notification_device: {
              device_uuid: deleteAllSubscriptionsDto[0].deviceUuid,
            },
            signer_address: IsNull(),
          },
        ],
      });
    });

    it('Should handle mixed signerAddress values in single request', async () => {
      const signerAddress = getAddress(faker.finance.ethereumAddress());
      const deleteAllSubscriptionsDto = deleteAllSubscriptionsDtoBuilder()
        .with('subscriptions', [
          {
            chainId: faker.string.numeric(),
            deviceUuid: fakeUuid(),
            safeAddress: getAddress(faker.finance.ethereumAddress()),
            // signerAddress omitted (undefined)
          },
          {
            chainId: faker.string.numeric(),
            deviceUuid: fakeUuid(),
            safeAddress: getAddress(faker.finance.ethereumAddress()),
            signerAddress: null,
          },
          {
            chainId: faker.string.numeric(),
            deviceUuid: fakeUuid(),
            safeAddress: getAddress(faker.finance.ethereumAddress()),
            signerAddress,
          },
        ])
        .build().subscriptions;

      const mockSubscriptions = [notificationSubscriptionBuilder().build()];
      notificationSubscriptionsRepository.find.mockResolvedValue(
        mockSubscriptions,
      );
      mockEntityManager.getRepository.mockReturnValue(
        notificationSubscriptionsRepository,
      );

      const args = {
        subscriptions: deleteAllSubscriptionsDto,
      };

      await notificationsRepository.deleteAllSubscriptions(args);

      expect(notificationSubscriptionsRepository.find).toHaveBeenCalledWith({
        where: [
          {
            chain_id: deleteAllSubscriptionsDto[0].chainId,
            safe_address: deleteAllSubscriptionsDto[0].safeAddress,
            push_notification_device: {
              device_uuid: deleteAllSubscriptionsDto[0].deviceUuid,
            },
            // No signer_address field for undefined
          },
          {
            chain_id: deleteAllSubscriptionsDto[1].chainId,
            safe_address: deleteAllSubscriptionsDto[1].safeAddress,
            push_notification_device: {
              device_uuid: deleteAllSubscriptionsDto[1].deviceUuid,
            },
            signer_address: IsNull(),
          },
          {
            chain_id: deleteAllSubscriptionsDto[2].chainId,
            safe_address: deleteAllSubscriptionsDto[2].safeAddress,
            push_notification_device: {
              device_uuid: deleteAllSubscriptionsDto[2].deviceUuid,
            },
            signer_address: signerAddress,
          },
        ],
      });
    });
  });
});
