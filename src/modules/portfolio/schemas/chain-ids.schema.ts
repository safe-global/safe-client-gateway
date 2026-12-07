// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';

/**
 * Most chains the Safe check looks the address up on. Every client sends one
 * chain, the Safe's own; the bound keeps a long list from an address that is
 * not a Safe to a few cached lookups instead of one per chain.
 */
export const MAX_SAFE_LOOKUP_CHAINS = 5;

/**
 * Comma-separated chain IDs, at least one, duplicates removed. Required: the
 * portfolio route looks for the Safe on these chains before any Zerion call.
 * There is no upper limit, so a client never gets an error for a long list;
 * the route bounds the lookups itself.
 */
export const ChainIdsSchema = z
  .string()
  .transform((val) => [
    ...new Set(
      val
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ])
  .pipe(z.array(ChainIdSchema).min(1));

export type ChainIds = z.infer<typeof ChainIdsSchema>;
