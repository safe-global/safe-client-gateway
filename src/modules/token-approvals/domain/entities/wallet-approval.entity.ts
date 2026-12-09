// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { NullableStringSchema } from '#/validation/entities/schemas/nullable.schema';

export type WalletApprovalToken = z.infer<typeof WalletApprovalTokenSchema>;
export type WalletApprovalSpender = z.infer<typeof WalletApprovalSpenderSchema>;
export type WalletApproval = z.infer<typeof WalletApprovalSchema>;
export type WalletApprovalsPage = z.infer<typeof WalletApprovalsPageSchema>;

// An invalid or non-HTTPS logo is dropped rather than failing the page.
const LogoSchema = z
  .url({ protocol: /^https$/ })
  .nullable()
  .catch(null);

const WalletApprovalTokenSchema = z.object({
  address: AddressSchema,
  name: NullableStringSchema,
  symbol: NullableStringSchema,
  logo: LogoSchema,
  possible_spam: z.boolean().nullish().default(null),
});

const WalletApprovalSpenderSchema = z.object({
  address: AddressSchema,
  address_label: NullableStringSchema,
  entity: NullableStringSchema,
  entity_logo: LogoSchema,
});

export const WalletApprovalSchema = z.object({
  token: WalletApprovalTokenSchema,
  spender: WalletApprovalSpenderSchema,
});

export const WalletApprovalsPageSchema = z.object({
  cursor: NullableStringSchema,
  result: z.array(WalletApprovalSchema),
});
