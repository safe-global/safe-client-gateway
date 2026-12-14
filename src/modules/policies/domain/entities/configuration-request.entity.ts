// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address, Hex } from 'viem';
import type { PolicyConfiguration } from '#/modules/policies/domain/entities/policy-configuration.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';

/**
 * Where one stored configuration request stands, worked out from its own Safe
 * transaction and the guard events that transaction and its successors emitted.
 */
export const ConfigurationRequestStatus = {
  /** Not executed, and its nonce is not used yet. */
  Queued: 'queued',
  /** Executed, and the indexer has not reached its block yet. */
  Processing: 'processing',
  /** Requested on-chain, before `readyAt`. */
  Delay: 'delay',
  /** Requested on-chain, from `readyAt` until `expiresAt`, neither applied nor cancelled. */
  Ready: 'ready',
  /** The root was applied in this request's window. */
  Applied: 'applied',
  /** The root was invalidated in this request's window, before it expired. */
  Cancelled: 'cancelled',
  /** The window closed with neither an apply nor a cancel before it. */
  Expired: 'expired',
  /** A setup executed without success. A request cannot fail: the guard reverts a failed execution. */
  Failed: 'failed',
  /** Not executed, and another transaction executed at its nonce. */
  Replaced: 'replaced',
  /** Not executed, and a rejection executed at its nonce. */
  Rejected: 'rejected',
  /** The Safe's latest removal applied, and the guard still on the Safe. */
  GuardRemoval: 'guard-removal',
  /** As `guard-removal`, with a transaction taking the guard off queued. */
  GuardRemovalPending: 'guard-removal-pending',
  /** The guard came off the Safe after this removal applied. */
  Removed: 'removed',
} as const;

export type ConfigurationRequestStatus =
  (typeof ConfigurationRequestStatus)[keyof typeof ConfigurationRequestStatus];

/**
 * How a request's root reaches the guard: `requestConfiguration` then
 * `applyConfiguration` after the delay, or `configureImmediately` at setup. A
 * removal is a request that lets the guard be taken off the Safe once applied.
 */
export const ConfigurationRequestKind = {
  Request: 'request',
  Setup: 'setup',
  Removal: 'removal',
} as const;

export type ConfigurationRequestKind =
  (typeof ConfigurationRequestKind)[keyof typeof ConfigurationRequestKind];

/** The statuses that still wait for a user action. */
export const ACTIVE_CONFIGURATION_REQUEST_STATUSES: ReadonlySet<ConfigurationRequestStatus> =
  new Set([
    ConfigurationRequestStatus.Queued,
    ConfigurationRequestStatus.Processing,
    ConfigurationRequestStatus.Delay,
    ConfigurationRequestStatus.Ready,
    ConfigurationRequestStatus.GuardRemoval,
    ConfigurationRequestStatus.GuardRemovalPending,
  ]);

/**
 * A Safe transaction linked to a request: its own, an apply or cancel of its
 * root, or one taking the guard off after a removal.
 */
export type LinkedTransaction = {
  /** `null` for an apply or cancel known only from its on-chain event. */
  safeTxHash: Hex | null;
  /** The Ethereum transaction; `null` until executed. */
  transactionHash: Hex | null;
  nonce: number | null;
  confirmations: number | null;
  confirmationsRequired: number | null;
  isExecuted: boolean;
  /** Not executed, and its nonce is the Safe's next one. */
  canRunNow: boolean;
  /** Unix seconds; `null` until executed. */
  executedAt: number | null;
};

/** One stored configuration request, with its status and linked transactions. */
export type ConfigurationRequest = {
  safe: SafeRef;
  /** The Safe transaction the request was stored for: its id. */
  safeTxHash: Hex;
  kind: ConfigurationRequestKind;
  /** `null` until the request is executed on a guard. */
  guard: Address | null;
  root: Hex;
  configurations: Array<PolicyConfiguration>;
  status: ConfigurationRequestStatus;
  /** Unix seconds of the block the root was requested in. */
  requestedAt: number | null;
  readyAt: number | null;
  expiresAt: number | null;
  /** Unix seconds the request was stored. */
  createdAt: number;
  transactions: {
    request: LinkedTransaction;
    apply: Array<LinkedTransaction>;
    cancel: Array<LinkedTransaction>;
    /** `setGuard(0)` transactions after an applied removal; empty on any other request. */
    guardRemoval: Array<LinkedTransaction>;
  };
};
