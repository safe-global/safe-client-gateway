// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import { DeviceType } from '#/modules/notifications/domain/v2/entities/device-type.entity';
import { NotificationType } from '#/modules/notifications/domain/v2/entities/notification-type.entity';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { UuidSchema } from '#/validation/entities/schemas/uuid.schema';

// Matches the varchar(255) column of push_notification_devices
const CLOUD_MESSAGING_TOKEN_MAX_LENGTH = 255;

const UpsertSubscriptionsDtoSafesSchema = z.object({
  chainId: ChainIdSchema,
  address: AddressSchema,
  // Each type may appear once, as the upsert cannot write the same row twice
  notificationTypes: z
    .array(z.enum(NotificationType))
    .refine((types) => new Set(types).size === types.length, {
      error: 'Duplicate notification type',
    }),
});

const CloudMessagingTokenSchema = z
  .string()
  .max(CLOUD_MESSAGING_TOKEN_MAX_LENGTH)
  // Postgres text columns cannot store null bytes
  .refine((value) => !value.includes('\u0000'), {
    error: 'Must not contain null bytes',
  });

// Each Safe may appear once, as the upsert cannot write the same row twice
const UniqueSafesSchema = z
  .array(UpsertSubscriptionsDtoSafesSchema)
  .superRefine((safes, ctx) => {
    const seen = new Set<string>();
    for (const [index, safe] of safes.entries()) {
      const key = `${safe.chainId}:${safe.address}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Duplicate Safe',
          path: [index],
        });
      }
      seen.add(key);
    }
  });

export const UpsertSubscriptionsDtoSchema = z.object({
  cloudMessagingToken: CloudMessagingTokenSchema,
  safes: UniqueSafesSchema,
  deviceType: z.enum(DeviceType),
  deviceUuid: UuidSchema.nullish().default(null),
});

export type UpsertSubscriptionsSafesDto = z.infer<
  typeof UpsertSubscriptionsDtoSafesSchema
>;

export type UpsertSubscriptionsDto = z.infer<
  typeof UpsertSubscriptionsDtoSchema
>;
