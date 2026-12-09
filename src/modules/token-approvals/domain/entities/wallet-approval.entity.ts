// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';

export type WalletApprovalToken = z.infer<typeof WalletApprovalTokenSchema>;
export type WalletApprovalSpender = z.infer<typeof WalletApprovalSpenderSchema>;
export type WalletApproval = z.infer<typeof WalletApprovalSchema>;
export type WalletApprovalsPage = z.infer<typeof WalletApprovalsPageSchema>;

const WalletApprovalTokenSchema = z.object({
  address: AddressSchema,
  name: z.string().nullish().default(null),
  symbol: z.string().nullish().default(null),
  // An invalid or non-HTTPS logo is dropped rather than failing the page.
  logo: z
    .url({ protocol: /^https$/ })
    .nullable()
    .catch(null),
  possible_spam: z.boolean().nullish().default(null),
});

const WalletApprovalSpenderSchema = z.object({
  address: AddressSchema,
  address_label: z.string().nullish().default(null),
  entity: z.string().nullish().default(null),
});

export const WalletApprovalSchema = z.object({
  token: WalletApprovalTokenSchema,
  spender: WalletApprovalSpenderSchema,
});

export const WalletApprovalsPageSchema = z.object({
  cursor: z.string().nullish().default(null),
  result: z.array(WalletApprovalSchema),
});
