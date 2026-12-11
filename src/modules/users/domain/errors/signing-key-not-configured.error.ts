// SPDX-License-Identifier: FSL-1.1-MIT

/** No key is configured to sign the safe-auth-service provision tokens. */
export class SigningKeyNotConfiguredError extends Error {
  override readonly name = 'SigningKeyNotConfiguredError';
}
