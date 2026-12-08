// SPDX-License-Identifier: FSL-1.1-MIT
import { createHash, randomBytes } from 'node:crypto';

/**
 * Bytes of entropy in a PKCE code verifier. 32 bytes encode to 43 base64url
 * characters, the minimum length RFC 7636 §4.1 allows.
 */
const PKCE_CODE_VERIFIER_BYTES = 32;

/**
 * Length of a base64url-encoded (unpadded) code verifier.
 */
export const PKCE_CODE_VERIFIER_LENGTH = Math.ceil(
  (PKCE_CODE_VERIFIER_BYTES * 4) / 3,
);

/**
 * RFC 7636 §4.2: the challenge is the base64url SHA-256 of the verifier.
 */
export const PKCE_CODE_CHALLENGE_METHOD = 'S256';

type PkcePair = {
  /** Secret: keep server-side and send only in the token exchange. */
  codeVerifier: string;
  /** Sent with the authorization request. */
  codeChallenge: string;
};

/**
 * Generates a PKCE ({@link https://datatracker.ietf.org/doc/html/rfc7636 RFC 7636})
 * code verifier and its {@link PKCE_CODE_CHALLENGE_METHOD} challenge.
 */
export function createPkcePair(): PkcePair {
  const codeVerifier = randomBytes(PKCE_CODE_VERIFIER_BYTES).toString(
    'base64url',
  );
  const codeChallenge = createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');
  return { codeVerifier, codeChallenge };
}
