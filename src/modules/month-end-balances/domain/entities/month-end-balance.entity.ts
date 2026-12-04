// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { RowSchema } from '#/datasources/db/v2/entities/row.entity';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import { FiatStringSchema } from '#/modules/portfolio/domain/entities/token-info.entity';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { DateStringSchema } from '#/validation/entities/schemas/date-string.schema';
import { FiatCodeSchema } from '#/validation/entities/schemas/fiat-code.schema';

/** The payload shape written today; a later shape gets the next number. */
export const MONTH_END_PAYLOAD_VERSION = 1;

/**
 * `in_progress` until every Safe is read (`complete`) or the last retry of
 * the capture window closes it with Safes unread (`incomplete`). A closed
 * row never changes.
 */
export const MonthEndBalanceState = {
  InProgress: 'in_progress',
  Complete: 'complete',
  Incomplete: 'incomplete',
} as const;

export const MonthEndBalanceStateSchema = z.enum(MonthEndBalanceState);

export type MonthEndBalanceState = z.infer<typeof MonthEndBalanceStateSchema>;

/**
 * The method that captured the row. `zerion` is the Zerion-first capture,
 * which values a Safe on a chain Zerion does not support from the Transaction
 * Service; each Safe records its own source. `balance_service` is reserved
 * for the capture from the balance service that the RFC adds later.
 */
export const MonthEndBalanceSource = {
  Zerion: 'zerion',
  BalanceService: 'balance_service',
} as const;

export const MonthEndBalanceSourceSchema = z.enum(MonthEndBalanceSource);

/** Where one Safe's value comes from; `tx_service` holds tokens only. */
export const MonthEndSafeSource = {
  Zerion: 'zerion',
  TxService: 'tx_service',
} as const;

export const MonthEndSafeSourceSchema = z.enum(MonthEndSafeSource);

export type MonthEndSafeSource = z.infer<typeof MonthEndSafeSourceSchema>;

/**
 * Whether a run has not tried a Safe yet, read it, or failed to read it. The
 * value `ok` of a read Safe is stored and served as is.
 */
export const MonthEndSafeStatus = {
  Pending: 'pending',
  Read: 'ok',
  Unavailable: 'unavailable',
} as const;

const MonthEndSafeStatusSchema = z.enum(MonthEndSafeStatus);

export type MonthEndSafeStatus = z.infer<typeof MonthEndSafeStatusSchema>;

/** Why a Safe is unavailable; a code, never a balance or an address. */
export const MonthEndReadError = {
  /** An upstream or the gateway's own limit refused the request as too many. */
  RateLimited: 'rate_limited',
  /** The upstream answered with a body that failed validation. */
  InvalidResponse: 'invalid_response',
  /** The upstream answered with an error, or could not be reached. */
  UpstreamError: 'upstream_error',
  /** Any other failure. */
  ReadFailed: 'read_failed',
  /** The capture window closed before a run tried the Safe. */
  NotAttempted: 'not_attempted',
} as const;

export const MonthEndReadErrorSchema = z.enum(MonthEndReadError);

export type MonthEndReadError = z.infer<typeof MonthEndReadErrorSchema>;

/** A decimal string such as `-12.5`; never a JSON number. */
export const DecimalStringSchema = FiatStringSchema;

/** The last day of a month, such as `2026-11-30`. */
export const PeriodEndSchema = z.iso.date();

/**
 * One line of a Safe: a token, or a protocol position. An asset is keyed by
 * chain, token address, type and protocol; the symbol is only for display.
 */
export const MonthEndHoldingSchema = z.object({
  chainId: ChainIdSchema,
  /** Null for the native token. */
  tokenAddress: AddressSchema.nullable(),
  /** `wallet` for a token, else the position type, such as `loan`. */
  type: z.string(),
  /** The app of a position; null for a token. */
  protocol: z.string().nullable(),
  symbol: z.string(),
  name: z.string(),
  /** Negative for debt. */
  quantity: DecimalStringSchema,
  /** Null when Zerion gives no unit price, as for a DeFi position. */
  price: DecimalStringSchema.nullable(),
  /** Negative for debt. */
  value: DecimalStringSchema.nullable(),
});

export type MonthEndHolding = z.infer<typeof MonthEndHoldingSchema>;

const MonthEndSafeIdentitySchema = z.object({
  chainId: ChainIdSchema,
  address: AddressSchema,
  /** The Workspace's name for the Safe when the row was created. */
  name: z.string().nullable(),
});

export type MonthEndSafeIdentity = z.infer<typeof MonthEndSafeIdentitySchema>;

/** A Safe that no run tried yet. */
const PendingSafeSchema = MonthEndSafeIdentitySchema.extend({
  status: z.literal(MonthEndSafeStatus.Pending),
});

/** A Safe that a run read; final. */
const ReadSafeSchema = MonthEndSafeIdentitySchema.extend({
  status: z.literal(MonthEndSafeStatus.Read),
  source: MonthEndSafeSourceSchema,
  fetchedAt: DateStringSchema,
  total: DecimalStringSchema,
  holdings: z.array(MonthEndHoldingSchema),
});

/** A Safe that a run tried without success; the next run tries again. */
const UnavailableSafeSchema = MonthEndSafeIdentitySchema.extend({
  status: z.literal(MonthEndSafeStatus.Unavailable),
  error: MonthEndReadErrorSchema,
  attemptedAt: DateStringSchema,
});

export const MonthEndSafeSchema = z.discriminatedUnion('status', [
  PendingSafeSchema,
  ReadSafeSchema,
  UnavailableSafeSchema,
]);

export type MonthEndSafe = z.infer<typeof MonthEndSafeSchema>;
export type ReadMonthEndSafe = z.infer<typeof ReadSafeSchema>;
/** A Safe that a run still has to read: pending or unavailable. */
export type OpenMonthEndSafe = Exclude<MonthEndSafe, ReadMonthEndSafe>;
export type UnavailableMonthEndSafe = z.infer<typeof UnavailableSafeSchema>;

/**
 * The encrypted part of a row, schema version 1: the Safes fixed when the
 * row was created, with their holdings once read.
 */
export const MonthEndBalancesPayloadSchema = z.object({
  safes: z.array(MonthEndSafeSchema),
});

export type MonthEndBalancesPayload = z.infer<
  typeof MonthEndBalancesPayloadSchema
>;

/** A row as stored: the payload is the encrypted JSON blob. */
export const MonthEndBalanceRowSchema = RowSchema.extend({
  spaceId: z.number().int().positive(),
  periodEnd: PeriodEndSchema,
  state: MonthEndBalanceStateSchema,
  /** The Workspace currency when the row was created; never changes. */
  fiatCode: FiatCodeSchema,
  source: MonthEndBalanceSourceSchema,
  /** The sum of the read Safes; null while in progress. */
  total: DecimalStringSchema.nullable(),
  safeCount: z.number().int().nonnegative(),
  capturedAt: z.date(),
  closedAt: z.date().nullable(),
  schemaVersion: z.number().int().positive(),
  payload: z.string(),
});

export type MonthEndBalanceRow = z.infer<typeof MonthEndBalanceRowSchema>;

/** The plain columns of a row, readable without a decrypt. */
export type MonthEndBalanceSummary = Omit<MonthEndBalanceRow, 'payload'>;

/** A row with its payload decrypted. */
export type MonthEndBalance = MonthEndBalanceSummary & {
  payload: MonthEndBalancesPayload;
};

/** What a write of an open row may change. */
export type MonthEndBalanceUpdate = Pick<
  MonthEndBalance,
  'state' | 'total' | 'closedAt' | 'payload'
>;
