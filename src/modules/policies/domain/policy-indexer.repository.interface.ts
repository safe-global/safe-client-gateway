// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address } from 'viem';
import type {
  PolicyIndexerGuardPolicyKind,
  PolicyIndexerRootEvents,
  PolicyIndexerState,
} from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';

export const IPolicyIndexerRepository = Symbol('IPolicyIndexerRepository');

export interface IPolicyIndexerRepository {
  /**
   * Current policy state for {@link safes}.
   * @param args.safes Array of Safe address and chain id pairs.
   * @param args.guardPolicyKinds The guard-policy kinds to read bindings for. The
   * answer carries no other kind, so a caller reporting none passes none.
   */
  getState(args: {
    safes: ReadonlyArray<SafeRef>;
    guardPolicyKinds: ReadonlyArray<PolicyIndexerGuardPolicyKind>;
  }): Promise<PolicyIndexerState>;

  /**
   * Every request, apply and invalidation of a configuration root on
   * {@link safes}, with the transaction that emitted it. Cached with the
   * Safe's policy state, and cleared with it.
   */
  getRootEvents(args: {
    safes: ReadonlyArray<SafeRef>;
  }): Promise<PolicyIndexerRootEvents>;

  /**
   * Forgets the cached policy state of one Safe.
   *
   * Called from the transaction hooks: every policy change is a Safe
   * transaction, and an allowance transfer updates the spending limit.
   */
  clearState(args: { chainId: string; safeAddress: Address }): Promise<void>;
}
