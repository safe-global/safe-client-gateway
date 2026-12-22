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
   * Safe transaction and root. Storing both again is a no-op. The caller must
   * have verified that `root` is the hash of `configurations`, and enforce the
   * per-Safe cap.
   */
  create(
    args: Omit<PolicyConfigurationRequest, 'id' | 'createdAt'> & {
      safeTxHash: Hex;
    },
  ): Promise<void>;

  /** Whether a Safe in a Space has {@link args.root} stored for {@link args.safeTxHash}. */
  exists(args: {
    spaceId: number;
    safe: SafeRef;
    safeTxHash: Hex;
    root: Hex;
  }): Promise<boolean>;

  /** The root of each request stored for {@link args.safe} in one Space. */
  findRootsBySafe(args: {
    spaceId: number;
    safe: SafeRef;
  }): Promise<Array<Hex>>;

  /** The first request per root of {@link args.safes} in one Space, oldest first. */
  findBySafes(args: {
    spaceId: number;
    safes: ReadonlyArray<SafeRef>;
  }): Promise<Array<SafePolicyGuardConfiguration>>;

  /**
   * The first request stored under {@link args.root} for a Safe in one Space,
   * or `null` when that Space stores none for it.
   */
  findByRoot(args: {
    spaceId: number;
    safe: SafeRef;
    root: Hex;
  }): Promise<SafePolicyGuardConfiguration | null>;

  /** Deletes every request stored under {@link args.root} for a Safe in a Space. */
  delete(args: { spaceId: number; safe: SafeRef; root: Hex }): Promise<void>;
}
