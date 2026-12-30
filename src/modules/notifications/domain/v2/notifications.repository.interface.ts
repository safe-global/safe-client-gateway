// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import type { Address } from 'viem';
import type { FirebaseNotification } from '#/datasources/push-notifications-api/entities/firebase-notification.entity';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { Subscriber } from '#/modules/notifications/domain/v2/entities/subscriber.entity';
import type { UpsertSubscriptionsDto } from '#/modules/notifications/domain/v2/entities/upsert-subscriptions.dto.entity';
import type { NotificationTypeResponseDto } from '#/modules/notifications/routes/v2/entities/notification-type-response.dto.entity';

export const INotificationsRepositoryV2 = Symbol('INotificationsRepositoryV2');

export interface INotificationsRepositoryV2 {
  /**
   * Sends a notification to a device. If its token is unregistered, the device
   * is deleted instead.
   *
   * @returns whether the notification was sent
   */
  enqueueNotification(args: {
    token: string;
    deviceUuid: UUID;
    notification: FirebaseNotification;
  }): Promise<boolean>;

  upsertSubscriptions(args: {
    authPayload: AuthPayload;
    upsertSubscriptionsDto: UpsertSubscriptionsDto;
  }): Promise<{
    deviceUuid: UUID;
  }>;

  getSafeSubscription(args: {
    authPayload: AuthPayload;
    deviceUuid: UUID;
    chainId: string;
    safeAddress: Address;
  }): Promise<Array<NotificationTypeResponseDto>>;

  getSubscribersBySafe(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<Array<Subscriber>>;

  deleteAllSubscriptions(args: {
    subscriptions: Array<{
      chainId: string;
      deviceUuid: UUID;
      safeAddress: Address;
      signerAddress?: Address | null;
    }>;
  }): Promise<void>;

  deleteSubscription(args: {
    deviceUuid: UUID;
    chainId: string;
    safeAddress: Address;
  }): Promise<void>;

  deleteDevice(deviceUuid: UUID): Promise<void>;
}
