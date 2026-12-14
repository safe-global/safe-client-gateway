// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address } from 'viem';

export const ISafePolicyGuardRepository = Symbol('ISafePolicyGuardRepository');

export interface ISafePolicyGuardRepository {
  /**
   * Reads the guard's immutable `EXPIRY()` from the chain, in seconds.
   * Throws when it cannot be read.
   */
  getExpiry(args: { chainId: string; guard: Address }): Promise<number>;
}
