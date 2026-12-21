// SPDX-License-Identifier: FSL-1.1-MIT
export const ISiweApi = Symbol('ISiweApi');

export interface ISiweApi {
  storeNonce(nonce: string): Promise<void>;

  /**
   * Removes a stored nonce. Resolves to true only for the one caller that
   * removed it, so an unknown, expired or already-consumed nonce yields false.
   */
  consumeNonce(nonce: string): Promise<boolean>;
}
