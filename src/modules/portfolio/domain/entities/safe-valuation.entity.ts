// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address } from 'viem';
import type { Balance } from '#/modules/balances/domain/entities/balance.entity';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import type { PortfolioSnapshot } from '#/modules/portfolio/domain/entities/portfolio-snapshot.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';

/** Where a Safe's value comes from: the shared portfolio snapshot, or the Transaction Service. */
export type SafeValuation =
  | { source: 'zerion'; snapshot: PortfolioSnapshot }
  | { source: 'tx_service'; balances: Array<Balance> };

/** A requested Safe whose chain resolved and whose address is a Safe on it. */
export type ResolvedSafe = {
  chain: Chain;
  address: Address;
  safe: Safe;
  /**
   * Its snapshot on a Zerion chain; its Transaction Service balances on any
   * other chain, or when the snapshot is missing.
   *
   * @throws when the Transaction Service fails, so the Safe is dropped rather than shown as 0
   */
  getValuation: () => Promise<SafeValuation>;
};

export type ValuationArgs = {
  currency: string;
  trusted: boolean;
  /** The calling service, logged as `source`. */
  source: string;
};
