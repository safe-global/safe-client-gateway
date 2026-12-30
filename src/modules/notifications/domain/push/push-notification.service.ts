// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import uniqBy from 'lodash/uniqBy';
import type { Address } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { JobType } from '#/datasources/job-queue/types/job-types';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { promiseWithTimeout } from '#/domain/common/utils/promise';
import { IJobQueueService } from '#/domain/interfaces/job-queue.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { Delegate } from '#/modules/delegate/domain/entities/delegate.entity';
import { isDelegatedByOwner } from '#/modules/delegate/domain/utils/delegate.utils';
import { IDelegatesV3Repository } from '#/modules/delegate/domain/v3/delegates.v3.repository.interface';
import type { Event } from '#/modules/hooks/routes/entities/event.entity';
import { TransactionEventType } from '#/modules/hooks/routes/entities/event-type.entity';
import type { IncomingEtherEvent } from '#/modules/hooks/routes/entities/schemas/incoming-ether.schema';
import type { IncomingTokenEvent } from '#/modules/hooks/routes/entities/schemas/incoming-token.schema';
import type { MessageCreatedEvent } from '#/modules/hooks/routes/entities/schemas/message-created.schema';
import type { PendingTransactionEvent } from '#/modules/hooks/routes/entities/schemas/pending-transaction.schema';
import type { MessageConfirmation } from '#/modules/messages/domain/entities/message-confirmation.entity';
import { IMessagesRepository } from '#/modules/messages/domain/messages.repository.interface';
import {
  type EventToNotify,
  NOTIFIABLE_EVENT_TYPES,
} from '#/modules/notifications/domain/push/entities/event-to-notify.entity';
import type {
  PushNotificationDeliveryJobData,
  PushNotificationJobResponse,
  ResolvedSubscriber,
} from '#/modules/notifications/domain/push/entities/push-notification-job-data.entity';
import type { IPushNotificationService } from '#/modules/notifications/domain/push/push-notification.service.interface';
import {
  type IncomingEtherNotification,
  type IncomingTokenNotification,
  type Notification,
  NotificationType,
} from '#/modules/notifications/domain/v2/entities/notification.entity';
import { INotificationsRepositoryV2 } from '#/modules/notifications/domain/v2/notifications.repository.interface';
import type { Confirmation } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

type Signer = {
  subscription: ResolvedSubscriber;
  address: Address;
  delegates: Array<Delegate>;
};

@Injectable()
export class PushNotificationService implements IPushNotificationService {
  private readonly subscriberLookupTimeoutMilliseconds: number;
  private readonly maxEarlySubscriberLookups: number;
  private earlySubscriberLookups = 0;

  constructor(
    @Inject(IJobQueueService)
    private readonly jobQueueService: IJobQueueService,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    @Inject(IDelegatesV3Repository)
    private readonly delegatesRepository: IDelegatesV3Repository,
    @Inject(IMessagesRepository)
    private readonly messagesRepository: IMessagesRepository,
    @Inject(INotificationsRepositoryV2)
    private readonly notificationsRepository: INotificationsRepositoryV2,
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
  ) {
    this.subscriberLookupTimeoutMilliseconds =
      configurationService.getOrThrow<number>(
        'pushNotifications.subscriberLookupTimeoutMilliseconds',
      );
    this.maxEarlySubscriberLookups = configurationService.getOrThrow<number>(
      'pushNotifications.maxEarlySubscriberLookups',
    );
  }

  /**
   * Enqueues a push notification event for processing, unless nobody would be
   * notified: most events belong to Safes without subscribers.
   * Errors are logged internally — callers are guaranteed this will not throw.
   *
   * @param event - The webhook {@link Event} to process
   */
  async enqueueEvent(event: Event): Promise<void> {
    if (!(this.shouldNotify(event) && (await this.hasSubscribers(event)))) {
      return;
    }
    try {
      await this.jobQueueService.addJob(JobType.PUSH_NOTIFICATION_EVENT, {
        event,
      });
    } catch (error) {
      this.loggingService.error(
        `Failed to enqueue push notification event: ${asError(error).message}`,
      );
    }
  }

  /**
   * Stage 1 pipeline: filter event → resolve subscribers → map notifications → out delivery jobs.
   *
   * @param event - The webhook {@link Event} to process
   * @returns Number of delivery jobs created.
   */
  async processEvent(event: Event): Promise<number> {
    if (!this.shouldNotify(event)) {
      return 0;
    }

    // Fetch Safe once for the entire event processing (eliminates N+1 getSafe calls)
    const safe = this.isOwnerOrDelegateOnlyEventToNotify(event)
      ? await this.safeRepository.getSafe({
          chainId: event.chainId,
          address: event.address,
        })
      : null;

    const subscriptions = await this.getRelevantSubscribers(event, safe);

    const deliveryJobCount = (
      await Promise.all(
        subscriptions.map(async (subscription): Promise<number> => {
          try {
            const notification = await this.mapEventNotification(event);

            if (!notification) {
              return 0;
            }

            await this.jobQueueService.addJob(
              JobType.PUSH_NOTIFICATION_DELIVERY,
              {
                token: subscription.cloudMessagingToken,
                deviceUuid: subscription.deviceUuid,
                notification: { data: notification },
                chainId: notification.chainId,
                safeAddress: notification.address,
                notificationType: notification.type,
              },
            );
            this.loggingService.debug({
              type: LogType.NotificationDeliveryQueued,
              chainId: notification.chainId,
              safeAddress: notification.address,
              notificationType: notification.type,
              deviceUuid: subscription.deviceUuid,
            });
            return 1;
          } catch (error) {
            this.loggingService.warn({
              type: LogType.NotificationError,
              event: `Failed to process subscription: ${asError(error).message}`,
              chainId: event.chainId,
              safeAddress: event.address,
            });
            return 0;
          }
        }),
      )
    ).reduce((sum, n) => sum + n, 0);

    this.loggingService.debug({
      type: LogType.NotificationEventProcessed,
      eventType: event.type,
      chainId: event.chainId,
      address: event.address,
      deliveryJobCount,
    });

    return deliveryJobCount;
  }

  /**
   * Stage 2 pipeline: deliver a single push notification to FCM.
   * Transient errors propagate (BullMQ retries).
   *
   * @param data - The data for the push notification delivery job
   * @returns Whether it was delivered. It is not if the token is unregistered.
   */
  async processDelivery(
    data: PushNotificationDeliveryJobData,
  ): Promise<PushNotificationJobResponse> {
    const delivered = await this.notificationsRepository.enqueueNotification({
      token: data.token,
      deviceUuid: data.deviceUuid,
      notification: data.notification,
    });
    if (delivered) {
      this.loggingService.debug({
        type: LogType.NotificationSent,
        chainId: data.chainId,
        safeAddress: data.safeAddress,
        notificationType: data.notificationType,
        deviceUuid: data.deviceUuid,
      });
    }
    return { delivered };
  }

  /**
   * Checks if the event is notifiable. Transfers that the Transaction Service
   * flagged as untrusted are not.
   *
   * @param event - The webhook {@link Event} to check
   * @returns True if the event is notifiable, false otherwise
   */
  private shouldNotify(event: Event): event is EventToNotify {
    if (event.type === TransactionEventType.INCOMING_TOKEN && !event.trusted) {
      this.loggingService.debug({
        type: LogType.NotificationSpamTokenDropped,
        eventType: event.type,
        chainId: event.chainId,
        address: event.address,
        tokenAddress: event.tokenAddress,
      });
      return false;
    }
    return NOTIFIABLE_EVENT_TYPES.has(event.type);
  }

  /**
   * @returns False only if the Safe is known to have no subscribers. A lookup
   * that fails, takes too long or finds no free place counts as true, as the
   * job repeats it.
   */
  private async hasSubscribers(event: EventToNotify): Promise<boolean> {
    if (this.earlySubscriberLookups >= this.maxEarlySubscriberLookups) {
      return true;
    }
    try {
      const subscribers = await promiseWithTimeout(
        this.lookUpSubscribers(event),
        this.subscriberLookupTimeoutMilliseconds,
      );
      return subscribers.length > 0;
    } catch (error) {
      this.loggingService.warn({
        type: LogType.NotificationError,
        event: `Failed to look up subscribers: ${asError(error).message}`,
        chainId: event.chainId,
        safeAddress: event.address,
      });
      return true;
    }
  }

  /**
   * Keeps its place until the lookup itself settles, also when nobody waits for
   * it any more, so that lookups cannot pile up in the connection pool.
   */
  private async lookUpSubscribers(
    event: EventToNotify,
  ): ReturnType<INotificationsRepositoryV2['getSubscribersBySafe']> {
    this.earlySubscriberLookups++;
    try {
      return await this.notificationsRepository.getSubscribersBySafe({
        chainId: event.chainId,
        safeAddress: event.address,
      });
    } finally {
      this.earlySubscriberLookups--;
    }
  }

  /**
   * Checks if the event is an owner or delegate only event.
   *
   * @param event - The webhook {@link Event} to check
   * @returns True if the event is an owner or delegate only event, false otherwise
   */
  private isOwnerOrDelegateOnlyEventToNotify(
    event: EventToNotify,
  ): event is PendingTransactionEvent | MessageCreatedEvent {
    // We only notify required confirmation events to owners or delegates
    // to prevent other subscribers from receiving "private" events
    return (
      event.type === TransactionEventType.PENDING_MULTISIG_TRANSACTION ||
      event.type === TransactionEventType.MESSAGE_CREATED
    );
  }

  /**
   * Gets whom to notify about the event, one subscriber per device.
   *
   * @param event - The webhook {@link Event} to get subscribers for
   * @param safe - Pre-fetched Safe (null for non-owner events)
   * @returns All subscribers, or for owner-only events those that have to sign
   */
  private async getRelevantSubscribers(
    event: EventToNotify,
    safe: Safe | null,
  ): Promise<Array<ResolvedSubscriber>> {
    const subscribers = await this.notificationsRepository.getSubscribersBySafe(
      { chainId: event.chainId, safeAddress: event.address },
    );
    const relevant =
      safe && this.isOwnerOrDelegateOnlyEventToNotify(event)
        ? await this.getMissingSigners(event, safe, subscribers)
        : subscribers;

    // Several keys can be registered on one device, which is notified once
    return uniqBy(relevant, 'cloudMessagingToken');
  }

  /**
   * Gets the subscribers that are an owner, or the delegate of one, and that
   * haven't signed yet (neither has their delegator).
   */
  private async getMissingSigners(
    event: PendingTransactionEvent | MessageCreatedEvent,
    safe: Safe,
    subscribers: Array<ResolvedSubscriber>,
  ): Promise<Array<ResolvedSubscriber>> {
    // Threshold 1 = already confirmed - do not notify
    if (safe.threshold === 1) {
      return [];
    }

    const signers = await this.getSigners(event, safe, subscribers);
    if (signers.length === 0) {
      return [];
    }

    // Read once for all. If it fails, the job is retried.
    const confirmations = await this.getConfirmations(event);
    if (!confirmations) {
      return [];
    }

    return signers
      .filter(
        ({ address, delegates }) =>
          !this.hasSubscriberSigned(address, confirmations, delegates),
      )
      .map(({ subscription }) => subscription);
  }

  private async getSigners(
    event: PendingTransactionEvent | MessageCreatedEvent,
    safe: Safe,
    subscribers: Array<ResolvedSubscriber>,
  ): Promise<Array<Signer>> {
    const resolved = await Promise.allSettled(
      subscribers.map(async (subscription): Promise<Signer | null> => {
        const address = subscription.subscriber;
        if (!address) {
          return null;
        }
        const delegates = await this.resolveSubscriberDelegates({
          safe,
          chainId: event.chainId,
          subscriber: address,
        });
        return delegates && { subscription, address, delegates };
      }),
    );

    return resolved.flatMap((result) =>
      result.status === 'fulfilled' && result.value ? [result.value] : [],
    );
  }

  private async getConfirmations(
    event: PendingTransactionEvent | MessageCreatedEvent,
  ): Promise<Array<Confirmation | MessageConfirmation> | null> {
    if (event.type === TransactionEventType.PENDING_MULTISIG_TRANSACTION) {
      const transaction = await this.safeRepository.getMultiSigTransaction({
        chainId: event.chainId,
        safeTransactionHash: event.safeTxHash,
      });
      return transaction.confirmations;
    }
    const message = await this.messagesRepository.getMessageByHash({
      chainId: event.chainId,
      messageHash: event.messageHash,
    });
    return message.confirmations;
  }

  /**
   * Resolves the subscriber's delegate records if they are an owner or delegate.
   *
   * @param args - The arguments to check
   * @returns Delegate records for the subscriber, or null if not an owner/delegate.
   *          Empty array means the subscriber is a direct owner (no delegate lookup needed).
   */
  private async resolveSubscriberDelegates(args: {
    safe: Safe;
    chainId: string;
    subscriber: Address;
  }): Promise<Array<Delegate> | null> {
    if (args.safe.owners.includes(args.subscriber)) {
      return [];
    }
    // Unfortunately, the delegate endpoint does not return any results when querying for the delegators of a safe. Instead, you need to query for the delegators of a delegate key.
    const delegates = await this.delegatesRepository.getDelegates({
      chainId: args.chainId,
      delegate: args.subscriber,
    });

    const results = delegates?.results ?? [];
    const isDelegate = results.some((delegate) =>
      isDelegatedByOwner(delegate, args.safe.owners),
    );

    return isDelegate ? results : null;
  }

  /**
   * Maps an {@link EventToNotify} to a notification.
   *
   * @param event - {@link EventToNotify} to map
   *
   * @returns The {@link Notification} if the conditions are met, otherwise null
   */
  // biome-ignore lint/suspicious/useAwait: async needed to wrap non-Promise returns in Promise
  private async mapEventNotification(
    event: EventToNotify,
  ): Promise<Notification | null> {
    if (
      event.type === TransactionEventType.INCOMING_ETHER ||
      event.type === TransactionEventType.INCOMING_TOKEN
    ) {
      return this.mapIncomingAssetEventNotification(event);
    }
    if (event.type === TransactionEventType.PENDING_MULTISIG_TRANSACTION) {
      return {
        type: NotificationType.CONFIRMATION_REQUEST,
        to: event.to,
        chainId: event.chainId,
        address: event.address,
        safeTxHash: event.safeTxHash,
      };
    }
    if (event.type === TransactionEventType.MESSAGE_CREATED) {
      return {
        type: NotificationType.MESSAGE_CONFIRMATION_REQUEST,
        chainId: event.chainId,
        address: event.address,
        messageHash: event.messageHash,
      };
    }
    if (event.type === TransactionEventType.DELETED_MULTISIG_TRANSACTION) {
      return {
        type: event.type,
        chainId: event.chainId,
        address: event.address,
        safeTxHash: event.safeTxHash,
      };
    }
    if (event.type === TransactionEventType.EXECUTED_MULTISIG_TRANSACTION) {
      return {
        type: event.type,
        chainId: event.chainId,
        address: event.address,
        to: event.to,
        safeTxHash: event.safeTxHash,
        txHash: event.txHash,
        // Stringified: FirebaseNotification['data'] only accepts strings and
        // deployed clients read `failed`.
        failed: event.isFailed ? 'true' : 'false',
        data: event.data,
      };
    }
    if (event.type === TransactionEventType.MODULE_TRANSACTION) {
      return {
        type: event.type,
        chainId: event.chainId,
        address: event.address,
        module: event.module,
        txHash: event.txHash,
      };
    }
    return null;
  }

  /**
   * Maps {@link IncomingEtherEvent} or {@link IncomingTokenEvent} to {@link IncomingEtherNotification} or {@link IncomingTokenNotification} if:
   *
   * - The asset was sent to the Safe by another address.
   *
   * @param event - {@link IncomingEtherEvent} or {@link IncomingTokenEvent} to map
   *
   * @returns - The {@link IncomingEtherNotification} or {@link IncomingTokenNotification} if the conditions are met, otherwise null
   */
  private async mapIncomingAssetEventNotification(
    event: IncomingEtherEvent | IncomingTokenEvent,
  ): Promise<IncomingEtherNotification | IncomingTokenNotification | null> {
    const incomingTransfers = await this.safeRepository
      .getIncomingTransfers({
        chainId: event.chainId,
        safeAddress: event.address,
        txHash: event.txHash,
      })
      .catch((error: unknown) => {
        this.loggingService.warn(
          `Failed to fetch incoming transfers for chain=${event.chainId} safe=${event.address} tx=${event.txHash}: ${asError(error).message}`,
        );
        return null;
      });

    // Transfer lookup failed suppress rather than risk notifying on a self-send
    if (incomingTransfers === null) {
      return null;
    }

    const transfer = incomingTransfers.results?.find(
      (result: { transactionHash: string }) => {
        return result.transactionHash === event.txHash;
      },
    );

    // Asset sent to self - do not notify
    if (transfer?.from === event.address) {
      return null;
    }

    if (event.type === TransactionEventType.INCOMING_TOKEN) {
      // Strip the boolean `trusted` flag: FirebaseNotification['data'] only accepts strings
      const { trusted: _trusted, ...notification } = event;
      return notification;
    }

    return event;
  }

  /**
   * Checks if the subscriber (or one of their delegators) has already signed.
   *
   * @param subscriber - The subscriber address to check
   * @param confirmations - The confirmations to check against
   * @param delegates - Pre-fetched delegate records for this subscriber
   * @returns True if the subscriber or a delegator has signed
   */
  private hasSubscriberSigned(
    subscriber: Address,
    confirmations: Array<Confirmation | MessageConfirmation>,
    delegates: Array<Delegate>,
  ): boolean {
    const delegators = delegates.map(
      (delegate: { delegator: Address }) => delegate.delegator,
    );
    return confirmations.some((confirmation) => {
      return (
        confirmation.owner === subscriber ||
        delegators.includes(confirmation.owner)
      );
    });
  }
}
