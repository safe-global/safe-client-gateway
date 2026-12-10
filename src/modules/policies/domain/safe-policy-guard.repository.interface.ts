// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address } from 'viem';

export const ISafePolicyGuardRepository = Symbol('ISafePolicyGuardRepository');

/** The `DELAY` and `EXPIRY` of a `SafePolicyGuard`, in seconds. */
export type SafePolicyGuardWindow = { delay: number; expiry: number };

export interface ISafePolicyGuardRepository {
  /**
   * Reads the guard's immutable `DELAY()` and `EXPIRY()` from the chain.
   * Throws when either cannot be read.
   */
  getWindow(args: {
    chainId: string;
    guard: Address;
  }): Promise<SafePolicyGuardWindow>;
}
