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
import {
  type EntityManager,
  type FindOptionsWhere,
  In,
  IsNull,
  Not,
  type Repository,
} from 'typeorm';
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
import {
  type Subscriber,
  SubscriberSchema,
} from '#/modules/notifications/domain/v2/entities/subscriber.entity';
import type { UpsertSubscriptionsDto } from '#/modules/notifications/domain/v2/entities/upsert-subscriptions.dto.entity';
import { RepeatedClears } from '#/modules/notifications/domain/v2/helpers/repeated-clears.helper';
import { toChainSafeAddress } from '#/modules/notifications/domain/v2/helpers/to-chain-safe-address.helper';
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

  private readonly subscribersTtlSeconds: number;
  private readonly subscriberWriteWindowMilliseconds: number;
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
    this.subscribersTtlSeconds =
      this.configurationService.getOrThrow<number>(
        'pushNotifications.getSubscribersBySafeTtlMilliseconds',
      ) / 1_000;
    this.subscriberWriteWindowMilliseconds =
      this.configurationService.getOrThrow<number>(
        'pushNotifications.subscriberWriteWindowMilliseconds',
      );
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
    const { upsertSubscriptionsDto } = args;
    const deviceUuid = upsertSubscriptionsDto.deviceUuid ?? crypto.randomUUID();
    const safes = upsertSubscriptionsDto.safes.map(({ chainId, address }) => ({
      chainId,
      safeAddress: address,
    }));
    // A new token is used for every Safe the device is subscribed to
    const safesWithOldToken = upsertSubscriptionsDto.deviceUuid
      ? await this.getSafesByDevice(
          await this.postgresDatabaseService.getRepository(
            NotificationSubscription,
          ),
          {
            device_uuid: deviceUuid,
            cloud_messaging_token: Not(
              upsertSubscriptionsDto.cloudMessagingToken,
            ),
          },
        )
      : [];

    await this.changeSubscribers([...safes, ...safesWithOldToken], () =>
      this.postgresDatabaseService.transaction(
        async (
          entityManager: EntityManager,
        ): Promise<Array<ChainSafeAddress>> => {
          const device = await this.upsertDevice(entityManager, {
            deviceUuid,
            upsertSubscriptionsDto,
          });
          await this.deletePreviousSubscriptions(entityManager, {
            deviceId: device.id,
            signerAddress: args.authPayload.signer_address,
            upsertSubscriptionsDto,
          });

          const subscriptions = await this.upsertSubscription(entityManager, {
            ...args,
            deviceId: device.id,
          });

          await this.insertSubscriptionNotificationTypes(entityManager, {
            subscriptions,
            upsertSubscriptionsDto,
          });

          return device.isChanged
            ? this.getSafesByDevice(
                entityManager.getRepository(NotificationSubscription),
                { id: device.id },
              )
            : safes;
        },
      ),
    );

    return { deviceUuid };
  }

  private async upsertDevice(
    entityManager: EntityManager,
    args: { deviceUuid: UUID; upsertSubscriptionsDto: UpsertSubscriptionsDto },
  ): Promise<Pick<NotificationDevice, 'id'> & { isChanged: boolean }> {
    const { raw: changedRows } = await entityManager.upsert(
      NotificationDevice,
      {
        device_uuid: args.deviceUuid,
        device_type: args.upsertSubscriptionsDto.deviceType,
        cloud_messaging_token: args.upsertSubscriptionsDto.cloudMessagingToken,
      },
      {
        conflictPaths: ['device_uuid'],
        skipUpdateIfNoValuesChanged: true,
      },
    );

    const device = await entityManager.findOneOrFail(NotificationDevice, {
      where: { device_uuid: args.deviceUuid },
    });

    return { id: device.id, isChanged: changedRows.length > 0 };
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
    repository: Repository<NotificationSubscription>,
    device: FindOptionsWhere<NotificationDevice>,
  ): Promise<Array<ChainSafeAddress>> {
    const subscriptions = await repository.find({
      select: { chain_id: true, safe_address: true },
      where: { push_notification_device: device },
    });
    return subscriptions.map(toChainSafeAddress);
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

  /**
   * Every chain event asks for the subscribers of its Safe, and most Safes
   * have none, so the empty result is cached too. Each write to the
   * subscriptions or devices of a Safe clears its entry.
   */
  public async getSubscribersBySafe(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<Array<Subscriber>> {
    const cacheDir = CacheRouter.getNotificationSubscribersCacheDir(args);
    const cached = await this.cacheService
      .hGet(cacheDir)
      .catch((error: unknown) => {
        this.loggingService.debug(
          `Failed to read cached subscribers, reading the database: ${asError(error).message}`,
        );
        return null;
      });
    if (cached !== null) {
      const { data } = SubscriberSchema.array().safeParse(JSON.parse(cached));
      if (data) {
        return data;
      }
    }

    const queryStartTimeMs = Date.now();
    const subscribers = await this.findSubscribersBySafe(args);
    await this.cacheService
      .hSetIfFresh(
        cacheDir,
        JSON.stringify(subscribers),
        this.subscribersTtlSeconds,
        queryStartTimeMs,
      )
      // Logged by the cache service. The database answered, so go on.
      .catch(() => false);
    return subscribers;
  }

  private async findSubscribersBySafe(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<Array<Subscriber>> {
    const notificationSubscriptionRepository =
      await this.postgresDatabaseService.getRepository<NotificationSubscription>(
        NotificationSubscription,
      );
    const subscriptions = await notificationSubscriptionRepository.find({
      where: {
        chain_id: args.chainId,
        safe_address: args.safeAddress,
      },
      relations: { push_notification_device: true },
    });

    return subscriptions.map((subscription) => ({
      subscriber: subscription.signer_address,
      deviceUuid: subscription.push_notification_device.device_uuid,
      cloudMessagingToken:
        subscription.push_notification_device.cloud_messaging_token,
    }));
  }

  public async deleteSubscription(args: {
    deviceUuid: UUID;
    chainId: string;
    safeAddress: Address;
  }): Promise<void> {
    const safes = await this.getSafesOfSubscriptions({
      chain_id: args.chainId,
      safe_address: args.safeAddress,
      push_notification_device: { device_uuid: args.deviceUuid },
    });

    await this.changeSubscribers(safes, () =>
      this.postgresDatabaseService.transaction(
        async (
          entityManager: EntityManager,
        ): Promise<Array<ChainSafeAddress>> => {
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
          return [args];
        },
      ),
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

    const safes = await this.getSafesOfSubscriptions(whereConditions);

    await this.changeSubscribers(safes, () =>
      this.postgresDatabaseService.transaction(
        async (
          entityManager: EntityManager,
        ): Promise<Array<ChainSafeAddress>> => {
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
          return subscriptions.map(toChainSafeAddress);
        },
      ),
    );
  }

  /** Empty if there is nothing to delete, so that no cache is cleared. */
  private async getSafesOfSubscriptions(
    where:
      | FindOptionsWhere<NotificationSubscription>
      | Array<FindOptionsWhere<NotificationSubscription>>,
  ): Promise<Array<ChainSafeAddress>> {
    const repository = await this.postgresDatabaseService.getRepository(
      NotificationSubscription,
    );
    const subscriptions = await repository.find({
      select: { chain_id: true, safe_address: true },
      where,
    });
    return subscriptions.map(toChainSafeAddress);
  }

  public async deleteDevice(deviceUuid: UUID): Promise<void> {
    const safes = await this.getSafesOfSubscriptions({
      push_notification_device: { device_uuid: deviceUuid },
    });

    await this.changeSubscribers(safes, () =>
      this.postgresDatabaseService.transaction(
        async (
          entityManager: EntityManager,
        ): Promise<Array<ChainSafeAddress>> => {
          // Locked, so that no Safe is added after they are listed
          const device = await entityManager.findOne(NotificationDevice, {
            select: { id: true },
            where: { device_uuid: deviceUuid },
            lock: { mode: 'pessimistic_write' },
          });
          if (!device) {
            throw new NotFoundException('No Device Found!');
          }
          const changedSafes = await this.getSafesByDevice(
            entityManager.getRepository(NotificationSubscription),
            { id: device.id },
          );
          await entityManager.delete(NotificationDevice, { id: device.id });
          return changedSafes;
        },
      ),
    );
  }

  /**
   * Runs a change to the subscribers of {@link safes} and clears their cache.
   * Redis cannot fail the change: a clear that fails is repeated in the
   * background.
   *
   * @param change - returns the Safes that it changed. They can be more than
   * {@link safes} if one was added at the same moment.
   */
  private async changeSubscribers(
    safes: ReadonlyArray<ChainSafeAddress>,
    change: () => Promise<ReadonlyArray<ChainSafeAddress>>,
  ): Promise<void> {
    // Keeps previous subscribers out of the cache also if this instance stops
    // between the commit and the clear after it.
    await this.waitForCache(
      Promise.allSettled(
        this.getCacheKeys(safes).map((key) =>
          this.cacheService.deleteByKey(
            key,
            this.subscriberWriteWindowMilliseconds,
          ),
        ),
      ),
    );
    let changedSafes = safes;
    try {
      changedSafes = await change();
    } finally {
      // Also when it fails, as a commit without an answer can be stored
      await this.waitForCache(
        this.repeatedClears.run(this.getCacheKeys(changedSafes)),
      );
    }
  }

  private getCacheKeys(safes: ReadonlyArray<ChainSafeAddress>): Array<string> {
    const keys = safes.flatMap(({ chainId, safeAddress }) => {
      // Rows and events have the checksummed address, a request may not
      const address = getAddress(safeAddress);
      return [
        CacheRouter.getNotificationSubscribersCacheKey({
          chainId,
          safeAddress: address,
        }),
        // Read by the previous release while both run, and after a rollback
        CacheRouter.getOrnCacheKey('getSubscribersBySafe', chainId, address),
      ];
    });
    return [...new Set(keys)];
  }

  /** Goes on without the cache if it does not answer in time. */
  private async waitForCache(work: Promise<unknown>): Promise<void> {
    await Promise.race([
      work,
      setTimeout(this.clearWaitMilliseconds, undefined, { ref: false }),
    ]);
  }
}
