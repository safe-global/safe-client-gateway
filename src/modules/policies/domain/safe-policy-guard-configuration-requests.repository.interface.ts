// SPDX-License-Identifier: FSL-1.1-MIT
import type { Hex } from 'viem';
import type {
  NewPolicyConfigurationRequest,
  StoredConfigurationRequest,
} from '#/modules/policies/domain/entities/policy-configuration-request.entity';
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
   * hash of `configurations`, and enforce the per-Safe cap.
   */
  create(args: NewPolicyConfigurationRequest): Promise<void>;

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

  /**
   * Every request stored with its Safe transaction for {@link args.safes} in
   * one Space, oldest first. Requests stored before the transaction was kept
   * are left out.
   */
  findTransactionsBySafes(args: {
    spaceId: number;
    safes: ReadonlyArray<SafeRef>;
  }): Promise<Array<StoredConfigurationRequest>>;

  /** Deletes the request stored under {@link args.root} for a Safe in a Space. */
  delete(args: { spaceId: number; safe: SafeRef; root: Hex }): Promise<void>;
}
