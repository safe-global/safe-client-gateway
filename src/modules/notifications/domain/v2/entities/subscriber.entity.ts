// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { NullableAddressSchema } from '#/validation/entities/schemas/nullable.schema';
import { UuidSchema } from '#/validation/entities/schemas/uuid.schema';

export const SubscriberSchema = z.object({
  subscriber: NullableAddressSchema,
  deviceUuid: UuidSchema,
  cloudMessagingToken: z.string(),
});

export type Subscriber = z.infer<typeof SubscriberSchema>;
