// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { TokenDetailsSchema } from '#/domain/common/schemas/token-metadata.schema';
import { NullableAddressSchema } from '#/validation/entities/schemas/nullable.schema';

export const FiatStringSchema = z
  .string()
  .regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/);

export const TokenInfoSchema = TokenDetailsSchema.extend({
  address: NullableAddressSchema,
  logoUri: z.string(),
  chainId: z.string(),
  trusted: z.boolean(),
  type: z.enum(['ERC20', 'NATIVE_TOKEN']),
  // Optional so portfolios cached before the field existed still parse
  fungibleId: z.string().nullable().optional(),
});

export type TokenInfo = z.infer<typeof TokenInfoSchema>;
