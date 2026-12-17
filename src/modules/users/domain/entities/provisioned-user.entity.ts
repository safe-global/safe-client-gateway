// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { UuidSchema } from '#/validation/entities/schemas/uuid.schema';

/**
 * One identity of a user, as safe-auth-service provisions it: the Auth0 `sub`
 * of an Auth0 login, the address of a wallet, or the email of an invite.
 *
 * Exactly one is sent, so a request never asks for two identities to end up
 * on the same account.
 */
export const ProvisionIdentitySchema = z.union([
  z.strictObject({ auth0Sub: z.string().min(1) }),
  z.strictObject({ address: AddressSchema }),
  z.strictObject({ email: z.email() }),
]);

export type ProvisionIdentity = z.infer<typeof ProvisionIdentitySchema>;

/**
 * the UUID as 32 lowercase hex characters, without dashes.
 */
const DashlessUuidSchema = z
  .string()
  .regex(/^[0-9a-f]{32}$/)
  .transform(
    (hex) =>
      `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
  )
  .pipe(UuidSchema);

export const ProvisionedUserSchema = z.object({
  userId: DashlessUuidSchema,
});

export type ProvisionedUser = z.infer<typeof ProvisionedUserSchema>;
