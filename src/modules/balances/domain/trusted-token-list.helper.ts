// SPDX-License-Identifier: FSL-1.1-MIT
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';

/** Chain feature that marks a chain as having a default (curated) token list. */
export const DEFAULT_TOKEN_LIST_FEATURE = 'DEFAULT_TOKENLIST';

/**
 * The `trusted` value to send to the Transaction Service. Only a chain with a
 * default token list has a curated list to filter by, so everywhere else it
 * asks for all tokens. The list comes from the chain's links in the v1 chain
 * config, which CGW reads: the flag is GLOBAL for the web app, so web sees it
 * on every chain, but the links still name the chains that have a list.
 *
 * @param args.chain - The chain the balances are read on
 * @param args.trusted - The value the client asked for
 * @returns `args.trusted` on a chain with a default token list, otherwise false
 */
export function getTxServiceTrusted(args: {
  chain: Chain;
  trusted: boolean;
}): boolean {
  return (
    args.trusted && args.chain.features.includes(DEFAULT_TOKEN_LIST_FEATURE)
  );
}
