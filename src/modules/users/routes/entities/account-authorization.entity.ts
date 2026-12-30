// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';

export const AccountAuthorizationAction = {
  LinkWallet: 'link-wallet',
  RemoveWallet: 'remove-wallet',
  DeleteAccount: 'delete-account',
} as const;

// Challenge IDs come from randomUUID(), so only v4 is ever valid.
export const AccountAuthorizationChallengeIdSchema = z
  .uuidv4()
  .transform((id) => id as UUID);

export const AccountAuthorizationRequestSchema = z.discriminatedUnion(
  'action',
  [
    z.object({
      action: z.enum([
        AccountAuthorizationAction.LinkWallet,
        AccountAuthorizationAction.RemoveWallet,
      ]),
      walletAddress: AddressSchema,
    }),
    z.object({ action: z.literal(AccountAuthorizationAction.DeleteAccount) }),
  ],
);

export type AccountAuthorizationRequest = z.infer<
  typeof AccountAuthorizationRequestSchema
>;

export class AccountAuthorizationChallengeResponse {
  @ApiProperty({ type: String, format: 'uuid' })
  challengeId!: UUID;

  @ApiProperty({ description: 'Exact message to sign with the current signer' })
  message!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;
}

export const AccountAuthorizationHeader = {
  Challenge: 'X-Account-Authorization-Challenge',
  Signature: 'X-Account-Authorization-Signature',
} as const;
