// SPDX-License-Identifier: FSL-1.1-MIT
import type { Hex } from 'viem';
import { z } from 'zod';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import { Erc20TransferRecipientSchema } from '#/modules/policies/domain/entities/active-policy.entity';
import { PolicyOperation } from '#/modules/policies/domain/entities/policy-operation.entity';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { HexSchema } from '#/validation/entities/schemas/hex.schema';

/**
 * `chainId` is an `Int` in the indexer and a decimal string everywhere in CGW.
 * Converted to a string here, then validated by the same `ChainIdSchema`.
 */
export const PolicyIndexerChainIdSchema = z
  .number()
  .int()
  .nonnegative()
  .transform(String)
  .pipe(ChainIdSchema);

/**
 * The indexer's `numeric` columns serialise as decimal **strings**, not numbers.
 *
 * Token amounts routinely exceed `Number.MAX_SAFE_INTEGER`, so they stay
 * strings all the way to the wire.
 */
export const PolicyIndexerBaseUnitsSchema = z
  .string()
  .regex(/^\d+$/, { error: 'Expected a decimal string of base units' });

/**
 * A `numeric` column that is safe to hold as a number: unix seconds, minutes
 * and counters. Rejected rather than truncated if it does not fit, so the
 * assumption fails loudly if the indexer ever widens one of these.
 */
export const PolicyIndexerIntegerSchema =
  PolicyIndexerBaseUnitsSchema.transform(Number).refine(Number.isSafeInteger, {
    error: 'Expected an integer within the safe range',
  });

/**
 * Whether the window boundary was recovered from the configuring call.
 *
 * `UNKNOWN` means it was not, so `lastResetMin` may be up to one period out.
 * A never-resetting allowance is `EXACT`: there is no boundary to be wrong
 * about.
 */
export const PolicyIndexerAllowanceResetPhaseSchema = z
  .enum(['EXACT', 'UNKNOWN'])
  .catch('UNKNOWN');

export type PolicyIndexerAllowanceResetPhase = z.infer<
  typeof PolicyIndexerAllowanceResetPhaseSchema
>;

/**
 * One allowance of the `AllowanceModule`, aggregated by the indexer per
 * `(module, safe, delegate, token)`.
 *
 * The module is not a same-address singleton and a chain can run more than one
 * version at once with independent storage, so `module` is part of the grain:
 * two versions holding limits for one Safe are two real allowances and are never
 * merged.
 *
 * `token` is the zero address for the native currency.
 *
 * The indexer no longer mirrors the delegate's registration onto this row, so
 * `isDelegateActive` is absent here and folded in by the repository - see
 * {@link PolicyIndexerSafeAllowance}.
 */
export const PolicyIndexerSafeAllowanceSchema = z.object({
  chainId: PolicyIndexerChainIdSchema,
  safe: AddressSchema,
  module: AddressSchema,
  moduleVersion: z.string(),
  delegate: AddressSchema,
  token: AddressSchema,
  /** Per-window ceiling. `0` means deleted, or never set. */
  amount: PolicyIndexerBaseUnitsSchema,
  /** Spent in the window beginning at `lastResetMin`. */
  spent: PolicyIndexerBaseUnitsSchema,
  /** `max(0, amount - spent)`, already clamped by the indexer. */
  remaining: PolicyIndexerBaseUnitsSchema,
  /**
   * Window length in **minutes**, matching the contract's unit. `0` never
   * resets, and is a real value rather than absence - it is the majority of
   * configured allowances on some deployments.
   */
  resetTimeMinutes: PolicyIndexerIntegerSchema,
  /**
   * Start of a window, in **minutes since the epoch**.
   */
  lastResetMin: PolicyIndexerIntegerSchema,
  resetPhase: PolicyIndexerAllowanceResetPhaseSchema,
  nonce: PolicyIndexerBaseUnitsSchema,
  /**
   * Unix seconds of the `SetAllowance` that (re-)established this allowance.
   */
  createdAt: PolicyIndexerIntegerSchema,
  /** Unix seconds of the last event that moved this row. */
  updatedAt: PolicyIndexerIntegerSchema,
});

/** One allowance exactly as the indexer serves it. */
export type PolicyIndexerSafeAllowanceRow = z.infer<
  typeof PolicyIndexerSafeAllowanceSchema
>;

/**
 * An allowance with the delegate's registration folded in.
 *
 * `isDelegateActive` is CGW's, not the indexer's: the repository reads it from
 * the `SafeDelegate` of the same `(chainId, safe, module, delegate)` in the same
 * response. An allowance outlives its delegate - `RemoveDelegate` unlinks a list
 * node and leaves the limit behind - so `false` means unspendable now, never
 * gone, and the limit returns to effect if the delegate is re-added.
 *
 * A row with no registration at all is `false` for the same reason: no
 * registration is a removed delegate, not a missing one.
 */
export type PolicyIndexerSafeAllowance = PolicyIndexerSafeAllowanceRow & {
  isDelegateActive: boolean;
};

/**
 * A delegate registration of the `AllowanceModule`, per
 * `(module, safe, delegate)`.
 *
 * `active` cycles: it means "cannot spend now", never "has no allowance".
 */
export const PolicyIndexerSafeDelegateSchema = z.object({
  chainId: PolicyIndexerChainIdSchema,
  safe: AddressSchema,
  module: AddressSchema,
  moduleVersion: z.string(),
  delegate: AddressSchema,
  active: z.boolean(),
  /** First registration; never moves. */
  addedAt: PolicyIndexerIntegerSchema,
  updatedAt: PolicyIndexerIntegerSchema,
});

export type PolicyIndexerSafeDelegate = z.infer<
  typeof PolicyIndexerSafeDelegateSchema
>;

export const PolicyIndexerGuardPolicyKindSchema = z.enum([
  'ERC20_TRANSFER',
  'ERC20_APPROVE',
  'ALLOWED_MODULE',
  'COSIGNER',
  'ALLOW',
  'DENY',
  'MULTISEND',
  'NATIVE_TRANSFER',
  'UNKNOWN',
]);

export type PolicyIndexerGuardPolicyKind = z.infer<
  typeof PolicyIndexerGuardPolicyKindSchema
>;

/** `ERC20TransferPolicy`'s accumulated recipient list for the bound token. */
export const PolicyIndexerErc20TransferStateSchema = z.object({
  recipients: z.array(Erc20TransferRecipientSchema),
});

/** `CoSignerPolicy`'s configured cosigner. */
export const PolicyIndexerCosignerStateSchema = z.object({
  cosigner: AddressSchema,
});

const PolicyIndexerGuardEnforcedPolicyBaseSchema = z.object({
  chainId: PolicyIndexerChainIdSchema,
  safe: AddressSchema,
  guard: AddressSchema,
  target: AddressSchema,
  /** Trimmed to four bytes by the indexer; the event carries 32. */
  selector: HexSchema,
  operation: z.enum(PolicyOperation),
  policy: AddressSchema,
});

export const PolicyIndexerGuardEnforcedPolicySchema = z.discriminatedUnion(
  'kind',
  [
    PolicyIndexerGuardEnforcedPolicyBaseSchema.extend({
      kind: z.literal('ERC20_TRANSFER'),
      state: PolicyIndexerErc20TransferStateSchema,
    }),
    PolicyIndexerGuardEnforcedPolicyBaseSchema.extend({
      kind: z.literal('COSIGNER'),
      state: PolicyIndexerCosignerStateSchema,
    }),
    PolicyIndexerGuardEnforcedPolicyBaseSchema.extend({
      kind: PolicyIndexerGuardPolicyKindSchema.exclude([
        'ERC20_TRANSFER',
        'COSIGNER',
      ]),
      state: z.unknown(),
    }),
  ],
);

export type PolicyIndexerGuardEnforcedPolicy = z.infer<
  typeof PolicyIndexerGuardEnforcedPolicySchema
>;

/**
 * Where a delayed configuration root stands on-chain.
 *
 * This is the current state, not a final one: applying or invalidating a root
 * clears the guard's storage, so the same root can be requested again and go
 * back to `PENDING`.
 */
export const PolicyIndexerRootStatusSchema = z.enum([
  'PENDING',
  'APPLIED',
  'INVALIDATED',
]);

export type PolicyIndexerRootStatus = z.infer<
  typeof PolicyIndexerRootStatusSchema
>;

/**
 * A configuration root, lower-cased as CGW computes and stores roots. Rebuilt
 * from `0x` so the result is a `Hex` without a cast.
 */
const PolicyIndexerRootSchema = HexSchema.transform(
  (root): Hex => `0x${root.slice(2).toLowerCase()}`,
);

/**
 * A delayed configuration root of a `SafePolicyGuard`, one per
 * `(guard, safe, root)`.
 */
export const PolicyIndexerConfigurationRootSchema = z.object({
  chainId: PolicyIndexerChainIdSchema,
  safe: AddressSchema,
  guard: AddressSchema,
  root: PolicyIndexerRootSchema,
  /**
   * Unix seconds `applyConfiguration` is valid from. It is the `timestamp` of
   * `RootConfigured`, which is already `block.timestamp + DELAY`.
   */
  readyAt: PolicyIndexerIntegerSchema,
  /** Unix seconds `applyConfiguration` is valid until: `readyAt + EXPIRY`. */
  expiresAt: PolicyIndexerIntegerSchema,
  status: PolicyIndexerRootStatusSchema,
});

/** One configuration root exactly as the indexer serves it. */
export type PolicyIndexerConfigurationRootRow = z.infer<
  typeof PolicyIndexerConfigurationRootSchema
>;

/**
 * A configuration root with its on-chain request time folded in.
 *
 * `requestedAt` is CGW's, not the root's: the repository reads it from the
 * {@link PolicyIndexerRootRequest} that set the root's current `readyAt`. It is
 * `null` when no such event was indexed, as for a request older than the
 * indexer's start block.
 */
export type PolicyIndexerConfigurationRoot =
  PolicyIndexerConfigurationRootRow & {
    requestedAt: number | null;
  };

/**
 * The chain of an event row. The indexer stores events without a `chainId`
 * column; the chain is the prefix of the id, `${chainId}_${blockNumber}_${logIndex}`.
 */
const PolicyIndexerEventChainIdSchema = z
  .string()
  .transform((id) => id.split('_')[0])
  .pipe(ChainIdSchema);

/** A transaction hash, lower-cased as the transaction service returns it. */
const PolicyIndexerTransactionHashSchema = HexSchema.transform(
  (hash): Hex => `0x${hash.slice(2).toLowerCase()}`,
);

/**
 * A `RootConfigured` event, one per `requestConfiguration` executed on chain.
 */
export const PolicyIndexerRootRequestSchema = z
  .object({
    id: PolicyIndexerEventChainIdSchema,
    safe: AddressSchema,
    guard: AddressSchema,
    root: PolicyIndexerRootSchema,
    /** The event's `timestamp`: `block.timestamp + DELAY`, the root's `readyAt`. */
    timestamp: PolicyIndexerIntegerSchema,
    /** Unix seconds of the block `requestConfiguration` executed in. */
    blockTimestamp: PolicyIndexerIntegerSchema,
  })
  .transform(({ id, timestamp, blockTimestamp, ...request }) => ({
    ...request,
    chainId: id,
    readyAt: timestamp,
    requestedAt: blockTimestamp,
  }));

export type PolicyIndexerRootRequest = z.infer<
  typeof PolicyIndexerRootRequestSchema
>;

const PolicyIndexerRootEventBaseSchema = z.object({
  id: PolicyIndexerEventChainIdSchema,
  safe: AddressSchema,
  guard: AddressSchema,
  root: PolicyIndexerRootSchema,
  blockNumber: z.number().int().nonnegative(),
  logIndex: z.number().int().nonnegative(),
  /** Unix seconds of the block the event was emitted in. */
  blockTimestamp: PolicyIndexerIntegerSchema,
  /** The Ethereum transaction that emitted the event. */
  transactionHash: PolicyIndexerTransactionHashSchema,
});

/** A `RootApplied` or `RootInvalidated` event of a `SafePolicyGuard`. */
export const PolicyIndexerRootEventSchema =
  PolicyIndexerRootEventBaseSchema.transform(
    ({ id, blockTimestamp, ...event }) => ({
      ...event,
      chainId: id,
      executedAt: blockTimestamp,
    }),
  );

export type PolicyIndexerRootEvent = z.infer<
  typeof PolicyIndexerRootEventSchema
>;

/**
 * A `RootConfigured` event with the transaction that emitted it, so it can be
 * told apart from another request of the same root.
 */
export const PolicyIndexerRootConfiguredSchema =
  PolicyIndexerRootEventBaseSchema.extend({
    /** `block.timestamp + DELAY`: the root's `readyAt`. */
    timestamp: PolicyIndexerIntegerSchema,
  }).transform(({ id, timestamp, blockTimestamp, ...event }) => ({
    ...event,
    chainId: id,
    executedAt: blockTimestamp,
    readyAt: timestamp,
  }));

export type PolicyIndexerRootConfigured = z.infer<
  typeof PolicyIndexerRootConfiguredSchema
>;

/**
 * Indexing progress, one entry per chain - `_meta` is a list, not an object.
 *
 * `isReady` only records that a chain caught up *once*, so it stays `true` while
 * the indexer falls behind. Staleness is `sourceBlock - progressBlock`.
 */
export const PolicyIndexerMetaSchema = z.object({
  chainId: PolicyIndexerChainIdSchema,
  progressBlock: z.number().int(),
  sourceBlock: z.number().int(),
  isReady: z.boolean(),
});

export type PolicyIndexerMeta = z.infer<typeof PolicyIndexerMetaSchema>;

/**
 * The envelope of the indexer's response: array shapes only.
 *
 * Rows are validated one by one by `PolicyIndexerRepository`, which drops and
 * logs the ones it cannot read. A single unreadable row - a policy kind added by
 * a newer indexer release, say - must not blank a Safe's policies.
 *
 * `PolicyIndexerApi` parses the same shape to slice and cache a response per
 * Safe, so it is defined once, here.
 */
export const PolicyIndexerRowsSchema = z.object({
  _meta: z.array(z.unknown()),
  SafeAllowance: z.array(z.unknown()),
  SafeDelegate: z.array(z.unknown()),
  GuardPolicyBinding: z.array(z.unknown()),
  ConfigurationRoot: z.array(z.unknown()),
  RootRequest: z.array(z.unknown()),
});

export type PolicyIndexerRows = z.infer<typeof PolicyIndexerRowsSchema>;

/** The envelope of the root events read: array shapes only. */
export const PolicyIndexerRootEventRowsSchema = z.object({
  _meta: z.array(z.unknown()),
  ConfigurationRoot: z.array(z.unknown()),
  RootConfigured: z.array(z.unknown()),
  RootApplied: z.array(z.unknown()),
  RootInvalidated: z.array(z.unknown()),
});

export type PolicyIndexerRootEventRows = z.infer<
  typeof PolicyIndexerRootEventRowsSchema
>;

/**
 * The validated root events read: every request, apply and invalidation of a
 * root on the requested Safes, with the transaction that emitted it.
 *
 * `roots` gives each guard's window: `expiresAt - readyAt` is its `EXPIRY`.
 */
export type PolicyIndexerRootEvents = {
  meta: ReadonlyArray<PolicyIndexerMeta>;
  roots: ReadonlyArray<PolicyIndexerConfigurationRootRow>;
  configured: ReadonlyArray<PolicyIndexerRootConfigured>;
  applied: ReadonlyArray<PolicyIndexerRootEvent>;
  invalidated: ReadonlyArray<PolicyIndexerRootEvent>;
};

/**
 * The validated read: current policy state for the requested Safes.
 */
export type PolicyIndexerState = {
  meta: ReadonlyArray<PolicyIndexerMeta>;
  allowances: ReadonlyArray<PolicyIndexerSafeAllowance>;
  delegates: ReadonlyArray<PolicyIndexerSafeDelegate>;
  guardPolicyBindings: ReadonlyArray<PolicyIndexerGuardEnforcedPolicy>;
  roots: ReadonlyArray<PolicyIndexerConfigurationRoot>;
};
