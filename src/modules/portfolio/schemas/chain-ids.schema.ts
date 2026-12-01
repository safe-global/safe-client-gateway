// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';

/**
 * Most distinct chain IDs one portfolio request may ask for. Every client
 * sends one chain, the Safe's own; the cap bounds the Safe lookups a non-Safe
 * address can trigger, one per chain.
 */
export const MAX_PORTFOLIO_CHAIN_IDS = 5;

/**
 * Comma-separated chain IDs, at least one, duplicates removed. Required: the
 * portfolio route looks for the Safe on these chains before any Zerion call,
 * so the list is capped and deduplicated to bound those lookups.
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
  .pipe(z.array(ChainIdSchema).min(1).max(MAX_PORTFOLIO_CHAIN_IDS));

export type ChainIds = z.infer<typeof ChainIdsSchema>;
