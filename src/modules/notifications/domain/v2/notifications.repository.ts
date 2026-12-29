// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import {
  Inject,
  Injectable,
  NotFoundException,
  type OnApplicationShutdown,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import get from 'lodash/get';
import { type EntityManager, In, IsNull } from 'typeorm';
import { type Address, getAddress } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheRouter } from '#/datasources/cache/cache.router';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import type { FirebaseNotification } from '#/datasources/push-notifications-api/entities/firebase-notification.entity';
import { IPushNotificationsApi } from '#/domain/interfaces/push-notifications-api.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { NotificationDevice } from '#/modules/notifications/datasources/entities/notification-devices.entity.db';
import { NotificationSubscription } from '#/modules/notifications/datasources/entities/notification-subscription.entity.db';
import { NotificationSubscriptionNotificationType } from '#/modules/notifications/datasources/entities/notification-subscription-notification-type.entity.db';
import { NotificationType } from '#/modules/notifications/datasources/entities/notification-type.entity.db';
import type { UpsertSubscriptionsDto } from '#/modules/notifications/domain/v2/entities/upsert-subscriptions.dto.entity';
import { RepeatedClears } from '#/modules/notifications/domain/v2/helpers/repeated-clears.helper';
import type { INotificationsRepositoryV2 } from '#/modules/notifications/domain/v2/notifications.repository.interface';
import type { NotificationTypeResponseDto } from '#/modules/notifications/routes/v2/entities/notification-type-response.dto.entity';
import type { ChainSafeAddress } from '#/modules/safe/domain/entities/chain-safe-address.entity';

@Injectable()
export class NotificationsRepositoryV2
  implements INotificationsRepositoryV2, OnApplicationShutdown
{
  /**
   * Firebase REST error message for the HTTP v1 API relevant to token registration:
   *
   * This error can be caused by missing registration tokens, or unregistered tokens.
   *
   * Missing Registration: If the message's target is a token value, check that the
   * request contains a registration token.
   *
   * Not registered: An existing registration token may cease to be valid in a number
   * of scenarios, including:
   * - If the client app unregisters with FCM.
   * - If the client app is automatically unregistered, which can happen if the user
   *   uninstalls the application. For example, on iOS, if the APNs Feedback Service
   *   reported the APNs token as invalid.
   * - If the registration token expires (for example, Google might decide to refresh
   *   registration tokens, or the APNs token has expired for iOS devices).
   * - If the client app is updated but the new version is not configured to receive
   *   messages.
   *
   * For all these cases, remove this registration token from the app server and stop
   * using it to send messages.
   *
   * @see https://firebase.google.com/docs/cloud-messaging/send-message#rest
   */
  static readonly UnregisteredErrorCode = 404;
  static readonly UnregisteredErrorStatus = 'UNREGISTERED';

  private readonly clearWaitMilliseconds: number;
  private readonly repeatedClears: RepeatedClears;

  constructor(
    @Inject(IPushNotificationsApi)
    private readonly pushNotificationsApi: IPushNotificationsApi,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
    @Inject(PostgresDatabaseService)
    private readonly postgresDatabaseService: PostgresDatabaseService,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(CacheService)
    private readonly cacheService: ICacheService,
  ) {
    this.clearWaitMilliseconds = this.configurationService.getOrThrow<number>(
      'pushNotifications.clearSubscribersWaitMilliseconds',
    );
    this.repeatedClears = new RepeatedClears(
      (key) => this.cacheService.deleteByKey(key),
      {
        retryDelayMilliseconds: this.configurationService.getOrThrow<number>(
          'pushNotifications.clearSubscribersRetryDelayMilliseconds',
        ),
        // An entry lives at most twice its cache time, with the deviation
        giveUpAfterMilliseconds: Math.max(
          this.configurationService.getOrThrow<number>(
            'pushNotifications.clearSubscribersGiveUpAfterMilliseconds',
          ),
          2 *
            this.configurationService.getOrThrow<number>(
              'pushNotifications.getSubscribersBySafeTtlMilliseconds',
            ),
        ),
        onGiveUp: (key) =>
          this.loggingService.warn(`Gave up clearing ${key}, it has expired`),
        onError: (error) =>
          this.loggingService.error(
            `Failed to repeat clears: ${asError(error).message}`,
          ),
      },
    );
  }

  /** Runs after the last request, and before the cache closes its connection. */
  public async onApplicationShutdown(): Promise<void> {
    await this.waitForCache(this.repeatedClears.finish());
    if (this.repeatedClears.openCount > 0) {
      this.loggingService.warn(
        `Stopping with ${this.repeatedClears.openCount} subscriber cache keys that could not be cleared`,
      );
    }
  }

  public async enqueueNotification(args: {
    token: string;
    deviceUuid: UUID;
    notification: FirebaseNotification;
  }): Promise<void> {
    try {
      await this.pushNotificationsApi.enqueueNotification(
        args.token,
        args.notification,
      );
    } catch (e) {
      if (this.isTokenUnregistered(e)) {
        this.loggingService.info(
          `Deleting device due to stale token ${args.deviceUuid}: ${e}`,
        );
        await this.deleteDevice(args.deviceUuid)
          // No need to log as datasource does
          .catch(() => null);
      } else {
        throw new UnprocessableEntityException(
          `Failed to enqueue notification, ${e}`,
        );
      }
    }
  }

  private isTokenUnregistered(error: unknown): boolean {
    const isNotFound =
      get(error, 'code') === NotificationsRepositoryV2.UnregisteredErrorCode;
    const isUnregistered =
      get(error, 'status') ===
      NotificationsRepositoryV2.UnregisteredErrorStatus;
    return isNotFound && isUnregistered;
  }

  public async upsertSubscriptions(args: {
    authPayload: AuthPayload;
    upsertSubscriptionsDto: UpsertSubscriptionsDto;
  }): Promise<{
    deviceUuid: UUID;
  }> {
    const deviceUuid = await this.changeSubscribers(
      async (entityManager, changedSafes): Promise<UUID> => {
        const device = await this.upsertDevice(entityManager, args);
        await this.deletePreviousSubscriptions(entityManager, {
          deviceId: device.id,
          signerAddress: args.authPayload.signer_address,
          upsertSubscriptionsDto: args.upsertSubscriptionsDto,
        });

        const subscriptions = await this.upsertSubscription(entityManager, {
          ...args,
          deviceId: device.id,
        });

        await this.insertSubscriptionNotificationTypes(entityManager, {
          subscriptions,
          upsertSubscriptionsDto: args.upsertSubscriptionsDto,
        });

        changedSafes.push(
          // A new token is used for every Safe the device is subscribed to
          ...(device.isChanged
            ? await this.getSafesByDevice(entityManager, device.id)
            : args.upsertSubscriptionsDto.safes.map(({ chainId, address }) => ({
                chainId,
                safeAddress: address,
              }))),
        );
        return device.device_uuid;
      },
    );

    return { deviceUuid };
  }

  private async upsertDevice(
    entityManager: EntityManager,
    args: {
      authPayload: AuthPayload;
      upsertSubscriptionsDto: UpsertSubscriptionsDto;
    },
  ): Promise<
    Pick<NotificationDevice, 'id' | 'device_uuid'> & { isChanged: boolean }
  > {
    const deviceUuid =
      args.upsertSubscriptionsDto.deviceUuid ?? crypto.randomUUID();

    const { raw: changedRows } = await entityManager.upsert(
      NotificationDevice,
      {
        device_uuid: deviceUuid,
        device_type: args.upsertSubscriptionsDto.deviceType,
        cloud_messaging_token: args.upsertSubscriptionsDto.cloudMessagingToken,
      },
      {
        conflictPaths: ['device_uuid'],
        skipUpdateIfNoValuesChanged: true,
      },
    );

    const device = await entityManager.findOneOrFail(NotificationDevice, {
      where: { device_uuid: deviceUuid },
    });

    return {
      id: device.id,
      device_uuid: deviceUuid,
      isChanged: changedRows.length > 0,
    };
  }

  private async deletePreviousSubscriptions(
    entityManager: EntityManager,
    args: {
      deviceId: number;
      signerAddress?: Address;
      upsertSubscriptionsDto: UpsertSubscriptionsDto;
    },
  ): Promise<void> {
    for (const safe of args.upsertSubscriptionsDto.safes) {
      await entityManager
        .createQueryBuilder()
        .delete()
        .from(NotificationSubscription)
        .where(
          `chain_id = :chainId
          AND safe_address = :safeAddress
          AND push_notification_device.id = :deviceId
          AND (
            signer_address = :signerAddress OR signer_address IS NULL
          )`,
          {
            chainId: safe.chainId,
            safeAddress: safe.address,
            deviceId: args.deviceId,
            signerAddress: args.signerAddress ?? null,
          },
        )
        .execute();
    }
  }

  private async upsertSubscription(
    entityManager: EntityManager,
    args: {
      authPayload: AuthPayload;
      upsertSubscriptionsDto: UpsertSubscriptionsDto;
      deviceId: number;
    },
  ): Promise<Array<NotificationSubscription>> {
    const subscriptionsToInsert: Array<Partial<NotificationSubscription>> = [];
    for (const safe of args.upsertSubscriptionsDto.safes) {
      const device = new NotificationDevice();
      device.id = args.deviceId;
      subscriptionsToInsert.push({
        chain_id: safe.chainId,
        safe_address: safe.address,
        signer_address: args.authPayload.signer_address ?? null,
        push_notification_device: device,
      });
    }

    const insertResult = await entityManager.upsert(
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
    const subscriptionIds: Array<number> = insertResult.identifiers.map(
      (subscriptionIdentifier) => subscriptionIdentifier.id,
    );

    const subscriptions = await this.getSubscriptionsById(
      entityManager,
      subscriptionIds,
    );

    return subscriptions;
  }

  private async getSubscriptionsById(
    entityManager: EntityManager,
    subscriptionIds: Array<number>,
  ): Promise<Array<NotificationSubscription>> {
    return await entityManager.find(NotificationSubscription, {
      where: { id: In(subscriptionIds) },
    });
  }

  private async getSafesByDevice(
    entityManager: EntityManager,
    deviceId: number,
  ): Promise<Array<ChainSafeAddress>> {
    const subscriptions = await entityManager.find(NotificationSubscription, {
      select: { chain_id: true, safe_address: true },
      where: { push_notification_device: { id: deviceId } },
    });
    return subscriptions.map((subscription) => ({
      chainId: subscription.chain_id,
      safeAddress: subscription.safe_address,
    }));
  }

  private async insertSubscriptionNotificationTypes(
    entityManager: EntityManager,
    arg: {
      upsertSubscriptionsDto: UpsertSubscriptionsDto;
      subscriptions: Array<NotificationSubscription>;
    },
  ): Promise<void> {
    const notificationTypesMap = new Map<string, NotificationType>(); // A map of all the notification types in request along with their database entity
    const notificationTypes = arg.upsertSubscriptionsDto.safes.flatMap(
      (safe) => safe.notificationTypes,
    );
    const uniqueNotificationTypes = new Set(notificationTypes);

    const notificationTypeObjects = await entityManager.find(NotificationType, {
      where: { name: In([...uniqueNotificationTypes]) },
    });

    for (const notificationTypeObject of notificationTypeObjects) {
      notificationTypesMap.set(
        notificationTypeObject.name,
        notificationTypeObject,
      );
    }

    const subscriptionNotificationTypes: Array<{
      notification_subscription: (typeof arg.subscriptions)[number] | undefined;
      notification_type: NotificationType | undefined;
    }> = [];
    for (const safe of arg.upsertSubscriptionsDto.safes) {
      const safeSubscription = arg.subscriptions.find(
        (subscriptions) =>
          subscriptions.chain_id === safe.chainId &&
          subscriptions.safe_address === safe.address,
      );

      for (const notificationType of safe.notificationTypes) {
        subscriptionNotificationTypes.push({
          notification_subscription: safeSubscription,
          notification_type: notificationTypesMap.get(notificationType),
        });
      }
    }

    await entityManager.upsert(
      NotificationSubscriptionNotificationType,
      subscriptionNotificationTypes,
      {
        conflictPaths: ['notification_subscription', 'notification_type'],
        skipUpdateIfNoValuesChanged: true,
      },
    );
  }

  public async getSafeSubscription(args: {
    authPayload: AuthPayload;
    deviceUuid: UUID;
    chainId: string;
    safeAddress: Address;
  }): Promise<Array<NotificationTypeResponseDto>> {
    if (!args.authPayload.signer_address) {
      throw new UnauthorizedException();
    }

    const notificationTypeRepository =
      await this.postgresDatabaseService.getRepository(NotificationType);

    return await notificationTypeRepository.find({
      select: {
        name: true,
      },
      where: {
        notification_subscription_notification_type: {
          notification_subscription: {
            push_notification_device: {
              device_uuid: args.deviceUuid,
            },
            chain_id: args.chainId,
            safe_address: args.safeAddress,
            signer_address: args.authPayload.signer_address,
          },
        },
      },
    });
  }

  public async getSubscribersBySafe(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<
    Array<{
      subscriber: Address | null;
      deviceUuid: UUID;
      cloudMessagingToken: string;
    }>
  > {
    const notificationSubscriptionRepository =
      await this.postgresDatabaseService.getRepository<NotificationSubscription>(
        NotificationSubscription,
      );

    const cacheTtl = this.configurationService.getOrThrow<number>(
      'pushNotifications.getSubscribersBySafeTtlMilliseconds',
    );

    const subscriptionsCacheKey = this.getSubscribersBySafeCacheKey({
      chainId: args.chainId,
      safeAddress: args.safeAddress,
    });
    const subscriptions = await notificationSubscriptionRepository.find({
      where: {
        chain_id: args.chainId,
        safe_address: args.safeAddress,
      },
      relations: { push_notification_device: true },
      cache: {
        id: subscriptionsCacheKey,
        milliseconds: cacheTtl,
      },
    });

    const output: Array<{
      subscriber: Address | null;
      deviceUuid: UUID;
      cloudMessagingToken: string;
    }> = [];

    for (const subscription of subscriptions) {
      output.push({
        subscriber: subscription.signer_address,
        deviceUuid: subscription.push_notification_device.device_uuid,
        cloudMessagingToken:
          subscription.push_notification_device.cloud_messaging_token,
      });
    }

    return output;
  }

  public async deleteSubscription(args: {
    deviceUuid: UUID;
    chainId: string;
    safeAddress: Address;
  }): Promise<void> {
    await this.changeSubscribers(
      async (entityManager, changedSafes): Promise<void> => {
        const subscriptionRepository = entityManager.getRepository(
          NotificationSubscription,
        );
        const subscription = await subscriptionRepository.findOne({
          where: {
            chain_id: args.chainId,
            safe_address: args.safeAddress,
            push_notification_device: {
              device_uuid: args.deviceUuid,
            },
          },
        });

        if (!subscription) {
          throw new NotFoundException('No Subscription Found!');
        }

        await subscriptionRepository.remove(subscription);
        changedSafes.push({
          chainId: args.chainId,
          safeAddress: args.safeAddress,
        });
      },
    );
  }

  public async deleteAllSubscriptions(args: {
    subscriptions: Array<{
      chainId: string;
      deviceUuid: UUID;
      safeAddress: Address;
      signerAddress?: Address | null;
    }>;
  }): Promise<void> {
    const whereConditions = args.subscriptions.map((subscription) => {
      const baseCondition = {
        chain_id: subscription.chainId,
        safe_address: subscription.safeAddress,
        push_notification_device: {
          device_uuid: subscription.deviceUuid,
        },
      };

      // Handle signerAddress: undefined (omitted) vs null (explicit) vs string (specific address)
      return subscription.signerAddress === undefined
        ? baseCondition
        : {
            ...baseCondition,
            signer_address:
              subscription.signerAddress === null
                ? IsNull()
                : subscription.signerAddress,
          };
    });

    await this.changeSubscribers(
      async (entityManager, changedSafes): Promise<void> => {
        const subscriptionRepository = entityManager.getRepository(
          NotificationSubscription,
        );
        const subscriptions = await subscriptionRepository.find({
          where: whereConditions,
        });

        if (!subscriptions.length) {
          throw new NotFoundException('No Subscription Found!');
        }

        await subscriptionRepository.remove(subscriptions);
        changedSafes.push(
          ...subscriptions.map((subscription) => ({
            chainId: subscription.chain_id,
            safeAddress: subscription.safe_address,
          })),
        );
      },
    );
  }

  public async deleteDevice(deviceUuid: UUID): Promise<void> {
    await this.changeSubscribers(
      async (entityManager, changedSafes): Promise<void> => {
        // Locked, so that no Safe is added after they are listed
        const device = await entityManager.findOne(NotificationDevice, {
          select: { id: true },
          where: { device_uuid: deviceUuid },
          lock: { mode: 'pessimistic_write' },
        });
        if (!device) {
          throw new NotFoundException('No Device Found!');
        }
        changedSafes.push(
          ...(await this.getSafesByDevice(entityManager, device.id)),
        );
        await entityManager.delete(NotificationDevice, { id: device.id });
      },
    );
  }

  private getSubscribersBySafeCacheKey(args: {
    chainId: string;
    safeAddress: Address;
  }): string {
    return CacheRouter.getOrnCacheKey(
      'getSubscribersBySafe',
      args.chainId,
      args.safeAddress,
    );
  }

  /**
   * Runs {@link change} in a transaction and then clears the Safes that it adds
   * to `changedSafes`. After the commit: until then a reader can cache the
   * previous rows. Also when it fails, as a commit without an answer can be stored.
   */
  private async changeSubscribers<T>(
    change: (
      entityManager: EntityManager,
      changedSafes: Array<ChainSafeAddress>,
    ) => Promise<T>,
  ): Promise<T> {
    const changedSafes: Array<ChainSafeAddress> = [];
    try {
      return await this.postgresDatabaseService.transaction((entityManager) =>
        change(entityManager, changedSafes),
      );
    } finally {
      await this.clearSubscribers(changedSafes);
    }
  }

  /**
   * Never throws, as the change is already stored. If the cache does not answer,
   * the caller goes on and the clears are repeated in the background.
   */
  private async clearSubscribers(
    safes: ReadonlyArray<ChainSafeAddress>,
  ): Promise<void> {
    const keys = safes.flatMap((safe) => {
      const { chainId } = safe;
      // Rows and events have the checksummed address, a request may not
      const safeAddress = getAddress(safe.safeAddress);
      return [
        this.getSubscribersBySafeCacheKey({ chainId, safeAddress }),
        // The next release reads the subscribers from this key. Clearing it from
        // now on keeps it correct while instances of both releases run.
        CacheRouter.getNotificationSubscribersCacheKey({
          chainId,
          safeAddress,
        }),
      ];
    });
    await this.waitForCache(this.repeatedClears.run(keys));
  }

  private async waitForCache(work: Promise<void>): Promise<void> {
    await Promise.race([
      work,
      setTimeout(this.clearWaitMilliseconds, undefined, { ref: false }),
    ]);
  }
}
