// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import {
  type PolicyIndexerRootEventRows,
  type PolicyIndexerRows,
  PolicyIndexerRowsSchema,
} from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';

/**
 * A GraphQL response envelope. Transport-level, so it is parsed in the
 * datasource rather than modelled as a domain entity: `data` stays opaque for
 * the repository to parse.
 */
export function policyIndexerResponseSchema<T extends z.ZodType>(data: T) {
  return z.object({
    data: data.optional(),
    errors: z
      .array(z.object({ message: z.string().optional() }))
      .nonempty()
      .optional(),
  });
}

export const PolicyIndexerResponseSchema = policyIndexerResponseSchema(
  PolicyIndexerRowsSchema,
);

export type PolicyIndexerResponse = z.infer<typeof PolicyIndexerResponseSchema>;

/**
 * Enough of a row to place it: which chain, and which Safe.
 *
 * Parsed rather than asserted, because the datasource has not validated the rows
 * at this point - that is the repository's job. `_meta` carries no `safe`, so its
 * rows are placed by chain alone.
 */
export const RowLocationSchema = z.union([
  z.object({
    chainId: z.number().int(),
    safe: z.string().optional(),
  }),
  // An event row has no `chainId`; its id starts with the chain.
  z
    .object({ id: z.string().regex(/^\d+_/), safe: z.string() })
    .transform(({ id, safe }) => ({
      chainId: Number(id.split('_')[0]),
      safe,
    })),
]);

export const ROW_FIELDS = [
  'SafeAllowance',
  'SafeDelegate',
  'GuardPolicyBinding',
  'ConfigurationRoot',
  'RootRequest',
] as const satisfies ReadonlyArray<keyof PolicyIndexerRows>;

export const ROOT_EVENT_ROW_FIELDS = [
  'ConfigurationRoot',
  'RootConfigured',
  'RootApplied',
  'RootInvalidated',
] as const satisfies ReadonlyArray<keyof PolicyIndexerRootEventRows>;
