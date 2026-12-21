// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';

export const AccountAuthorizationChallengeSchema = z.object({
  binding: z.string().length(64),
  expiresAt: z.date(),
});

export type AccountAuthorizationChallenge = z.infer<
  typeof AccountAuthorizationChallengeSchema
>;

/**
 * How an account write was authorized. A SIWE binding must be consumed in the
 * same transaction as the write; an OIDC session carries no binding.
 */
export type AccountAuthorization =
  | { method: 'oidc' }
  | { method: 'siwe'; binding: string };
