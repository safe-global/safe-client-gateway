// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';

export type TokenAllowance = z.infer<typeof TokenAllowanceSchema>;

export type TokenAllowances = z.infer<typeof TokenAllowancesSchema>;

export type TokenAllowancePair = Pick<TokenAllowance, 'token' | 'spender'>;

const TokenAllowanceSchema = z.object({
  token: AddressSchema,
  spender: AddressSchema,
  // null when the call reverted or did not return a uint256
  allowance: z.bigint().nullable(),
  decimals: z.number().int().nullable(),
});

const TokenAllowancesSchema = z.object({
  allowances: z.array(TokenAllowanceSchema),
  isComplete: z.boolean(),
});
