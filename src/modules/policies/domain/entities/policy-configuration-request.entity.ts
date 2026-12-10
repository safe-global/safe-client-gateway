// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { RowSchema } from '#/datasources/db/v2/entities/row.entity';
import { PolicyConfigurationsSchema } from '#/modules/policies/domain/entities/policy-configuration.entity';
import { SafeRefSchema } from '#/modules/policies/domain/entities/safe-ref.entity';
import { HexSchema } from '#/validation/entities/schemas/hex.schema';
import { UuidSchema } from '#/validation/entities/schemas/uuid.schema';

/**
 * The `Configuration[]` behind a delayed configuration root, stored per Space,
 * Safe and the Safe transaction that requested it. Rows are immutable, hence
 * no `updatedAt`. `safeTxHash` is null for rows stored before it was kept.
 */
export const PolicyConfigurationRequestSchema = RowSchema.omit({
  updatedAt: true,
}).extend({
  id: UuidSchema,
  spaceId: z.number().int(),
  chainId: SafeRefSchema.shape.chainId,
  safeAddress: SafeRefSchema.shape.address,
  safeTxHash: HexSchema.nullable(),
  root: HexSchema,
  configurations: PolicyConfigurationsSchema,
  createdBy: z.number().int(),
});

export type PolicyConfigurationRequest = z.infer<
  typeof PolicyConfigurationRequestSchema
>;

/**
 * A stored request with the Safe transaction it was stored for, as read back:
 * the address the caller asked for and the hash in plaintext.
 */
export const StoredConfigurationRequestSchema =
  PolicyConfigurationRequestSchema.pick({
    chainId: true,
    safeAddress: true,
    root: true,
    configurations: true,
    createdAt: true,
  }).extend({ safeTxHash: HexSchema });

export type StoredConfigurationRequest = z.infer<
  typeof StoredConfigurationRequestSchema
>;

/** A request to store: the Safe transaction it was verified against is known. */
export type NewPolicyConfigurationRequest = Omit<
  PolicyConfigurationRequest,
  'id' | 'createdAt' | 'safeTxHash'
> & {
  safeTxHash: NonNullable<PolicyConfigurationRequest['safeTxHash']>;
};
