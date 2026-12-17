// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address, Hex } from 'viem';
import type { PolicyConfigurationRequest } from '#/modules/policies/domain/entities/policy-configuration-request.entity';
import type { SafePolicyGuardConfiguration } from '#/modules/policies/domain/entities/safe-policy-guard-configuration.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';

export const ISafePolicyGuardConfigurationRequestsRepository = Symbol(
  'ISafePolicyGuardConfigurationRequestsRepository',
);

export interface ISafePolicyGuardConfigurationRequestsRepository {
  /**
   * Stores the configurations of a request for a Safe in a Space, one per
   * Safe transaction and root. Storing the same transaction and root again is
   * a no-op. The caller must have verified the transaction, that `root` is the
   * hash of `configurations`, and enforce the per-Space cap.
   */
  create(
    args: Omit<PolicyConfigurationRequest, 'id' | 'createdAt'>,
  ): Promise<void>;

  /** Whether {@link args.safeTxHash} is stored for {@link args.root} of a Safe in a Space. */
  exists(args: {
    spaceId: number;
    safe: SafeRef;
    safeTxHash: Hex;
    root: Hex;
  }): Promise<boolean>;

  /** How many requests a Space stores, across all its Safes and statuses. */
  countBySpace(spaceId: number): Promise<number>;

  /** The distinct roots stored for {@link args.safe} in one Space. */
  findRootsBySafe(args: {
    spaceId: number;
    safe: SafeRef;
  }): Promise<Array<Hex>>;

  /**
   * The configurations stored for {@link args.safes} in one Space, the first
   * request per root, oldest first.
   */
  findBySafes(args: {
    spaceId: number;
    safes: ReadonlyArray<SafeRef>;
  }): Promise<Array<SafePolicyGuardConfiguration>>;

  /** Deletes the request stored under {@link args.root} for a Safe in a Space. */
  delete(args: { spaceId: number; safe: SafeRef; root: Hex }): Promise<void>;

  /**
   * Deletes the rows of one Safe transaction, in every Space holding the
   * Safe. The caller must have established that the transaction is deleted.
   */
  deleteByTransaction(args: {
    chainId: string;
    safeAddress: Address;
    safeTxHash: Hex;
  }): Promise<void>;
}
