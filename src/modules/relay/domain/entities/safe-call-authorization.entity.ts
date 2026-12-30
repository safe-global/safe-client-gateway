// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address } from 'viem';

/** A verified authorization. A Safe executes at most one transaction per nonce. */
export type SafeCallAuthorization = {
  safe: Address;
  /** `null` for a recovery, which does not use the Safe's nonce. */
  nonce: bigint | null;
};
