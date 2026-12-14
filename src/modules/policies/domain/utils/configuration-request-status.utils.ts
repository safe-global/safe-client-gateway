// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type Address,
  type Hex,
  isAddressEqual,
  toFunctionSelector,
} from 'viem';
import { isQueuedTransaction } from '#/domain/common/utils/safe';
import { toSecondsTimestamp } from '#/domain/common/utils/time';
import {
  ACTIVE_CONFIGURATION_REQUEST_STATUSES,
  type ConfigurationRequest,
  ConfigurationRequestKind,
  ConfigurationRequestStatus,
  type LinkedTransaction,
} from '#/modules/policies/domain/entities/configuration-request.entity';
import type {
  PolicyIndexerRootConfigured,
  PolicyIndexerRootEvent,
  PolicyIndexerRootEvents,
} from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { PolicyConfiguration } from '#/modules/policies/domain/entities/policy-configuration.entity';
import type { StoredConfigurationRequest } from '#/modules/policies/domain/entities/policy-configuration-request.entity';
import { PolicyType } from '#/modules/policies/domain/entities/policy-type.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import { getPolicyTypeOfContract } from '#/modules/policies/domain/policy-deployments.constants';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';

/** An `applyConfiguration` or `invalidateRoot` of a root, by a Safe transaction. */
export type RootCall = {
  kind: 'apply' | 'cancel';
  guard: Address;
  root: Hex;
  transaction: MultisigTransaction;
};

/** The Safe's guard setters a removal lets through the guard. */
const GUARD_SETTER_SELECTORS: ReadonlyArray<Hex> = [
  toFunctionSelector('function setGuard(address)'),
  toFunctionSelector('function setModuleGuard(address)'),
];

type Position = Pick<PolicyIndexerRootEvent, 'blockNumber' | 'logIndex'>;

type ClosingEvent = PolicyIndexerRootEvent & { kind: 'apply' | 'cancel' };

/**
 * The status and linked transactions of each stored request of one Safe.
 *
 * A request is identified by its own Safe transaction. On-chain events are tied
 * to it by that transaction's hash, then ordered by block and log index: a
 * request owns the guard state of its root from its `RootConfigured` until the
 * root's next `RootConfigured`, and the first apply or invalidation in between
 * closes it. An executed apply or cancel of its root the indexer has not
 * reached yet keeps it processing. A request whose transaction neither service
 * holds is left out.
 *
 * A setup, whose transaction applies the root at once with
 * `configureImmediately`, emits no `RootConfigured`: it is applied once the
 * indexer has reached its block.
 *
 * Safe transactions of the Safe in one Ethereum transaction ran in nonce
 * order, so the last of them emitted the last of its events.
 *
 * @param args.transactions The Safe transaction of each request, by safeTxHash.
 * @param args.setups The guard of each setup request, by safeTxHash.
 * @param args.rejectedNonces The nonces at which a rejection was executed.
 * @param args.events The Safe's root events, scoped to its chain.
 * @param args.queuedCalls The applies and cancels in the Safe's queue.
 * @param args.executedCalls The applies and cancels the Safe executed last.
 * @param args.guardSlots The Safe's current guard and module guard.
 * @param args.guardRemovals The Safe's transactions that take the guard off
 * with `setGuard(0)`: queued, or among those it executed last.
 * @param args.indexingGracePeriodMs How long after its last change a fully
 * confirmed transaction the Safe nonce has passed may still be awaiting its
 * execution in the Transaction Service.
 * @param args.now Unix seconds.
 */
export function resolveConfigurationRequests(args: {
  safe: SafeRef;
  safeNonce: number;
  requests: ReadonlyArray<StoredConfigurationRequest>;
  transactions: ReadonlyMap<Hex, MultisigTransaction>;
  setups: ReadonlyMap<Hex, Address>;
  rejectedNonces: ReadonlySet<number>;
  events: PolicyIndexerRootEvents;
  queuedCalls: ReadonlyArray<RootCall>;
  executedCalls: ReadonlyArray<RootCall>;
  guardSlots: { guard: Address | null; moduleGuard: Address | null };
  guardRemovals: ReadonlyArray<MultisigTransaction>;
  indexingGracePeriodMs: number;
  now: number;
}): Array<ConfigurationRequest> {
  const configured = [...args.events.configured].sort(byPosition);
  const closing: Array<ClosingEvent> = [
    ...args.events.applied.map((event) => ({
      ...event,
      kind: 'apply' as const,
    })),
    ...args.events.invalidated.map((event) => ({
      ...event,
      kind: 'cancel' as const,
    })),
  ].sort(byPosition);
  const indexedBlock =
    args.events.meta.find((meta) => meta.chainId === args.safe.chainId)
      ?.progressBlock ?? null;
  // EXPIRY is a constant of each guard.
  const expiryOf = (guard: Address): number | null => {
    const root = args.events.roots.find((root) =>
      isAddressEqual(root.guard, guard),
    );
    return root ? root.expiresAt - root.readyAt : null;
  };

  const resolved = args.requests.flatMap((request) => {
    const transaction = args.transactions.get(request.safeTxHash);
    if (!transaction) {
      return [];
    }
    const item: ConfigurationRequest = {
      safe: args.safe,
      safeTxHash: request.safeTxHash,
      kind: kindOf(request, args),
      guard: null,
      root: request.root,
      configurations: request.configurations,
      status: ConfigurationRequestStatus.Queued,
      requestedAt: null,
      readyAt: null,
      expiresAt: null,
      createdAt: toSecondsTimestamp(request.createdAt),
      transactions: {
        request: linkedOf(transaction, args.safeNonce),
        apply: [],
        cancel: [],
        guardRemoval: [],
      },
    };

    if (!transaction.isExecuted) {
      item.status = unexecutedStatus(transaction, args);
      return [item];
    }

    const setupGuard = args.setups.get(request.safeTxHash);
    if (setupGuard) {
      item.guard = setupGuard;
      item.status = setupStatus(transaction, indexedBlock);
      return [item];
    }

    const requested = requestEventOf({
      configured,
      transaction,
      root: request.root,
      siblings: siblingsOf(transaction, request.root, args),
    });
    if (!requested) {
      item.status = ConfigurationRequestStatus.Processing;
      return [item];
    }

    const expiry = expiryOf(requested.guard);
    item.guard = requested.guard;
    item.requestedAt = requested.executedAt;
    item.readyAt = requested.readyAt;
    item.expiresAt = expiry === null ? null : requested.readyAt + expiry;

    const next = configured.find(
      (event) => sameRoot(event, requested) && isAfter(event, requested),
    );
    const owned = closing.filter(
      (event) =>
        sameRoot(event, requested) &&
        isAfter(event, requested) &&
        (!next || isAfter(next, event)),
    );
    for (const event of owned) {
      item.transactions[event.kind].push(executedLinkOf(event));
    }
    const unindexed =
      owned.length > 0 || next
        ? []
        : args.executedCalls.filter(
            (call) =>
              sameRoot(call, requested) &&
              isPastIndexer(call.transaction, indexedBlock) &&
              isBefore(call.transaction, item.expiresAt),
          );
    for (const call of unindexed) {
      item.transactions[call.kind].push(
        linkedOf(call.transaction, args.safeNonce),
      );
    }
    item.status =
      unindexed.length > 0
        ? ConfigurationRequestStatus.Processing
        : windowStatus({
            expiresAt: item.expiresAt,
            readyAt: requested.readyAt,
            closedBy: owned[0] ?? null,
            supersededBy: next ?? null,
            now: args.now,
          });
    return [item];
  });

  for (const call of args.queuedCalls) {
    const owner = ownerOf(resolved, call);
    owner?.transactions[call.kind].push(
      linkedOf(call.transaction, args.safeNonce),
    );
  }
  resolveGuardRemoval(resolved, args);

  return resolved;
}

function kindOf(
  request: StoredConfigurationRequest,
  args: { safe: SafeRef; setups: ReadonlyMap<Hex, Address> },
): ConfigurationRequestKind {
  if (args.setups.has(request.safeTxHash)) {
    return ConfigurationRequestKind.Setup;
  }
  return isGuardRemoval(request.configurations, args.safe)
    ? ConfigurationRequestKind.Removal
    : ConfigurationRequestKind.Request;
}

/**
 * Whether {@link configurations} let the guard be taken off {@link safe}: they
 * allow its `setGuard` and `setModuleGuard`, which the guard otherwise blocks.
 */
export function isGuardRemoval(
  configurations: ReadonlyArray<PolicyConfiguration>,
  safe: SafeRef,
): boolean {
  return GUARD_SETTER_SELECTORS.every((selector) =>
    configurations.some(
      (configuration) =>
        isAddressEqual(configuration.target, safe.address) &&
        configuration.selector.toLowerCase() === selector &&
        getPolicyTypeOfContract(safe.chainId, configuration.policy) ===
          PolicyType.Allow,
    ),
  );
}

/**
 * Takes the Safe's latest applied removal on to the guard coming off: links
 * the `setGuard(0)` transactions queued or executed since it applied, and
 * reads whether the guard is still on. An older removal stays applied.
 */
function resolveGuardRemoval(
  requests: ReadonlyArray<ConfigurationRequest>,
  args: {
    safeNonce: number;
    guardSlots: { guard: Address | null; moduleGuard: Address | null };
    guardRemovals: ReadonlyArray<MultisigTransaction>;
  },
): void {
  const latest = requests
    .filter(
      (request) =>
        request.kind === ConfigurationRequestKind.Removal &&
        request.status === ConfigurationRequestStatus.Applied,
    )
    .map((request) => ({ request, appliedAt: appliedAtOf(request) }))
    .sort((a, b) => a.appliedAt - b.appliedAt)
    .at(-1);
  if (!latest) {
    return;
  }
  const { request: removal, appliedAt } = latest;

  const attempts = args.guardRemovals.filter((transaction) =>
    transaction.isExecuted
      ? transaction.executionDate !== null &&
        toSecondsTimestamp(transaction.executionDate) >= appliedAt
      : isQueuedTransaction({ safe: { nonce: args.safeNonce }, transaction }),
  );
  removal.transactions.guardRemoval = attempts.map((transaction) =>
    linkedOf(transaction, args.safeNonce),
  );

  const isGuardOn = [args.guardSlots.guard, args.guardSlots.moduleGuard].some(
    (slot) =>
      slot !== null &&
      removal.guard !== null &&
      isAddressEqual(slot, removal.guard),
  );
  // A setup only runs once the guard is off.
  const isSetUpAgain = requests.some(
    (request) =>
      request.kind === ConfigurationRequestKind.Setup &&
      request.status !== ConfigurationRequestStatus.Failed &&
      (request.transactions.request.executedAt ?? 0) > appliedAt,
  );
  if (
    !isGuardOn ||
    isSetUpAgain ||
    attempts.some((transaction) => transaction.isSuccessful === true)
  ) {
    removal.status = ConfigurationRequestStatus.Removed;
  } else {
    removal.status = attempts.some((transaction) => !transaction.isExecuted)
      ? ConfigurationRequestStatus.GuardRemovalPending
      : ConfigurationRequestStatus.GuardRemoval;
  }
}

/** Unix seconds the apply that closed an applied request executed. */
function appliedAtOf(request: ConfigurationRequest): number {
  return (
    request.transactions.apply.find((apply) => apply.isExecuted)?.executedAt ??
    0
  );
}

function unexecutedStatus(
  transaction: MultisigTransaction,
  args: {
    safeNonce: number;
    rejectedNonces: ReadonlySet<number>;
    indexingGracePeriodMs: number;
    now: number;
  },
): ConfigurationRequestStatus {
  if (isQueuedTransaction({ safe: { nonce: args.safeNonce }, transaction })) {
    return ConfigurationRequestStatus.Queued;
  }
  if (isLikelyPendingIndexing(transaction, args)) {
    return ConfigurationRequestStatus.Processing;
  }
  return args.rejectedNonces.has(transaction.nonce)
    ? ConfigurationRequestStatus.Rejected
    : ConfigurationRequestStatus.Replaced;
}

/**
 * Whether the Safe nonce passed {@link transaction} because it just executed,
 * before the Transaction Service marked it executed: it was fully confirmed
 * and changed within the grace period.
 */
function isLikelyPendingIndexing(
  transaction: MultisigTransaction,
  args: { indexingGracePeriodMs: number; now: number },
): boolean {
  const isConfirmed =
    (transaction.confirmations?.length ?? 0) >=
    transaction.confirmationsRequired;
  return (
    isConfirmed &&
    transaction.modified !== null &&
    args.now * 1_000 - transaction.modified.getTime() <
      args.indexingGracePeriodMs
  );
}

/**
 * A setup applies its root at once, when it succeeds: the guard is not
 * installed yet to revert a failed execution.
 */
function setupStatus(
  transaction: MultisigTransaction,
  indexedBlock: number | null,
): ConfigurationRequestStatus {
  if (transaction.isSuccessful === false) {
    return ConfigurationRequestStatus.Failed;
  }
  const isIndexed =
    indexedBlock !== null &&
    transaction.blockNumber !== null &&
    indexedBlock >= transaction.blockNumber;
  return isIndexed
    ? ConfigurationRequestStatus.Applied
    : ConfigurationRequestStatus.Processing;
}

/** Whether {@link transaction} succeeded in a block the indexer has not reached. */
function isPastIndexer(
  transaction: MultisigTransaction,
  indexedBlock: number | null,
): boolean {
  return (
    transaction.isSuccessful !== false &&
    (indexedBlock === null ||
      transaction.blockNumber === null ||
      transaction.blockNumber > indexedBlock)
  );
}

/** Whether {@link transaction} executed before {@link expiresAt}, if any. */
function isBefore(
  transaction: MultisigTransaction,
  expiresAt: number | null,
): boolean {
  return (
    expiresAt === null ||
    transaction.executionDate === null ||
    toSecondsTimestamp(transaction.executionDate) < expiresAt
  );
}

/**
 * The executed request transactions of {@link root} in the Ethereum
 * transaction of {@link transaction}, itself included.
 */
function siblingsOf(
  transaction: MultisigTransaction,
  root: Hex,
  args: {
    requests: ReadonlyArray<StoredConfigurationRequest>;
    transactions: ReadonlyMap<Hex, MultisigTransaction>;
  },
): Array<MultisigTransaction> {
  return args.requests.flatMap((request) => {
    const sibling = args.transactions.get(request.safeTxHash);
    return request.root === root &&
      sibling?.isExecuted &&
      isIn(sibling, transaction.transactionHash)
      ? [sibling]
      : [];
  });
}

/** The `RootConfigured` of {@link root} that {@link transaction} emitted. */
function requestEventOf(args: {
  configured: ReadonlyArray<PolicyIndexerRootConfigured>;
  transaction: MultisigTransaction;
  root: Hex;
  siblings: ReadonlyArray<MultisigTransaction>;
}): PolicyIndexerRootConfigured | null {
  const emitted = args.configured.filter(
    (event) =>
      isIn(args.transaction, event.transactionHash) && event.root === args.root,
  );
  const ordered = [...args.siblings].sort(byNonce);
  const index = ordered.findIndex(
    (sibling) => sibling.safeTxHash === args.transaction.safeTxHash,
  );
  return emitted[emitted.length - ordered.length + index] ?? null;
}

/** Whether {@link transaction} executed in the Ethereum transaction {@link hash}. */
function isIn(transaction: MultisigTransaction, hash: Hex | null): boolean {
  return (
    hash !== null &&
    transaction.transactionHash?.toLowerCase() === hash.toLowerCase()
  );
}

/**
 * The first of apply, cancel and expiry wins. An invalidation of an expired
 * root, or a new request of it, leaves it expired.
 */
function windowStatus(args: {
  readyAt: number;
  expiresAt: number | null;
  closedBy: ClosingEvent | null;
  supersededBy: PolicyIndexerRootConfigured | null;
  now: number;
}): ConfigurationRequestStatus {
  const hasExpiredBy = (time: number): boolean =>
    args.expiresAt !== null && time >= args.expiresAt;

  if (args.closedBy?.kind === 'apply') {
    return ConfigurationRequestStatus.Applied;
  }
  const closedAt =
    args.closedBy?.executedAt ?? args.supersededBy?.executedAt ?? null;
  if (closedAt !== null) {
    return hasExpiredBy(closedAt)
      ? ConfigurationRequestStatus.Expired
      : ConfigurationRequestStatus.Cancelled;
  }
  if (hasExpiredBy(args.now)) {
    return ConfigurationRequestStatus.Expired;
  }
  return args.now < args.readyAt
    ? ConfigurationRequestStatus.Delay
    : ConfigurationRequestStatus.Ready;
}

/**
 * The live request a queued apply or cancel of a root belongs to: the one
 * holding the root on the guard, else the latest executed one whose event is
 * not indexed yet. Never a queued request, on which the call would revert, nor
 * the request the call is part of, as when a request again first invalidates
 * the root.
 */
function ownerOf(
  requests: ReadonlyArray<ConfigurationRequest>,
  call: RootCall,
): ConfigurationRequest | null {
  const candidates = requests.filter(
    (request) =>
      request.root === call.root &&
      request.safeTxHash !== call.transaction.safeTxHash &&
      request.status !== ConfigurationRequestStatus.Queued &&
      ACTIVE_CONFIGURATION_REQUEST_STATUSES.has(request.status) &&
      (request.guard === null || isAddressEqual(request.guard, call.guard)),
  );
  return (
    candidates.find((request) => request.guard !== null) ??
    candidates.at(-1) ??
    null
  );
}

function linkedOf(
  transaction: MultisigTransaction,
  safeNonce: number,
): LinkedTransaction {
  return {
    safeTxHash: transaction.safeTxHash,
    transactionHash: transaction.transactionHash,
    nonce: transaction.nonce,
    confirmations: transaction.confirmations?.length ?? 0,
    confirmationsRequired: transaction.confirmationsRequired,
    isExecuted: transaction.isExecuted,
    canRunNow: !transaction.isExecuted && transaction.nonce === safeNonce,
    executedAt: transaction.executionDate
      ? toSecondsTimestamp(transaction.executionDate)
      : null,
  };
}

function executedLinkOf(event: PolicyIndexerRootEvent): LinkedTransaction {
  return {
    safeTxHash: null,
    transactionHash: event.transactionHash,
    nonce: null,
    confirmations: null,
    confirmationsRequired: null,
    isExecuted: true,
    canRunNow: false,
    executedAt: event.executedAt,
  };
}

function sameRoot(
  a: { guard: Address; root: Hex },
  b: { guard: Address; root: Hex },
): boolean {
  return a.root === b.root && isAddressEqual(a.guard, b.guard);
}

function isAfter(a: Position, b: Position): boolean {
  return byPosition(a, b) > 0;
}

function byNonce(a: MultisigTransaction, b: MultisigTransaction): number {
  return a.nonce - b.nonce;
}

function byPosition(a: Position, b: Position): number {
  return a.blockNumber - b.blockNumber || a.logIndex - b.logIndex;
}
