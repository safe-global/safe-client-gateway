// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';

/** Hex SHA-256 digest; the migration's `varchar(64)` must match. */
export const ACCOUNT_AUTHORIZATION_BINDING_LENGTH = 64;

/**
 * A short-lived, single-use nonce row keyed by its binding digest; it has no
 * id or timestamps because it is deleted on use or expiry.
 */
const AccountAuthorizationChallengeSchema = z.object({
  binding: z.string().length(ACCOUNT_AUTHORIZATION_BINDING_LENGTH),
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
