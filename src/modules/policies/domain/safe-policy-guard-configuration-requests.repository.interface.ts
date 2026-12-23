// SPDX-License-Identifier: FSL-1.1-MIT
import type { Hex } from 'viem';
import type { PolicyConfigurationRequest } from '#/modules/policies/domain/entities/policy-configuration-request.entity';
import type { SafePolicyGuardConfiguration } from '#/modules/policies/domain/entities/safe-policy-guard-configuration.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';

export const ISafePolicyGuardConfigurationRequestsRepository = Symbol(
  'ISafePolicyGuardConfigurationRequestsRepository',
);

export interface ISafePolicyGuardConfigurationRequestsRepository {
  /**
   * Stores the configurations of a request for a Safe in a Space, keyed by
   * root. Storing a stored root again is a no-op. The caller must have
   * verified that `root` is the hash of `configurations`, and enforce the
   * per-Space cap.
   */
  create(
    args: Omit<PolicyConfigurationRequest, 'id' | 'createdAt' | 'deletedAt'>,
  ): Promise<void>;

  /** How many requests one Space stores, across all its Safes, deleted ones included. */
  countBySpace(spaceId: number): Promise<number>;

  /** The roots stored for {@link args.safe} in one Space, deleted ones included. */
  findRootsBySafe(args: {
    spaceId: number;
    safe: SafeRef;
  }): Promise<Array<Hex>>;

  /** The configurations stored for {@link args.safes} in one Space, deleted ones included, oldest first. */
  findBySafes(args: {
    spaceId: number;
    safes: ReadonlyArray<SafeRef>;
  }): Promise<Array<SafePolicyGuardConfiguration>>;

  /**
   * The configurations stored under {@link args.root} for a Safe in one Space,
   * deleted or not, or `null` when that Space stores none for it.
   */
  findByRoot(args: {
    spaceId: number;
    safe: SafeRef;
    root: Hex;
  }): Promise<SafePolicyGuardConfiguration | null>;

  /** Marks the request stored under {@link args.root} for a Safe in a Space as deleted. */
  delete(args: { spaceId: number; safe: SafeRef; root: Hex }): Promise<void>;
}
