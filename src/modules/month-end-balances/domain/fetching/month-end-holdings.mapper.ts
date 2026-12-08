// SPDX-License-Identifier: FSL-1.1-MIT
import { formatUnits } from 'viem';
import { z } from 'zod';
import type { Balance } from '#/modules/balances/domain/entities/balance.entity';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import {
  type MonthEndHolding,
  MonthEndHoldingSchema,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import type { Portfolio } from '#/modules/portfolio/domain/entities/portfolio.entity';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';

const MonthEndHoldingsSchema = z.array(MonthEndHoldingSchema);

function toQuantity(rawBalance: string, decimals: number): string {
  return formatUnits(BigInt(rawBalance), decimals);
}

/**
 * The holdings of one Safe on one chain: the same token and position rows
 * that the Workspace total adds up, so their values sum to that total.
 *
 * @throws {ZodError} when a row does not fit the stored holding shape
 */
export function holdingsFromPortfolio(args: {
  portfolio: Pick<Portfolio, 'tokenBalances' | 'positionBalances'>;
  chainId: string;
}): Array<MonthEndHolding> {
  const tokens = args.portfolio.tokenBalances
    .filter((token) => token.tokenInfo.chainId === args.chainId)
    .map((token) => ({
      chainId: token.tokenInfo.chainId,
      tokenAddress: token.tokenInfo.address,
      fungibleId: token.tokenInfo.fungibleId ?? null,
      type: PositionType.wallet,
      protocol: null,
      symbol: token.tokenInfo.symbol,
      name: token.tokenInfo.name,
      quantity: toQuantity(token.balance, token.tokenInfo.decimals),
      price: token.price ?? null,
      value: token.balanceFiat ?? null,
    }));
  const positions = args.portfolio.positionBalances.flatMap((app) =>
    app.groups
      .flatMap(({ items }) => items)
      .filter((item) => item.tokenInfo.chainId === args.chainId)
      .map((item) => ({
        chainId: item.tokenInfo.chainId,
        tokenAddress: item.tokenInfo.address,
        fungibleId: item.tokenInfo.fungibleId ?? null,
        type: item.type,
        protocol: app.appInfo.name,
        symbol: item.tokenInfo.symbol,
        name: item.tokenInfo.name,
        quantity: toQuantity(item.balance, item.tokenInfo.decimals),
        price: null,
        value: item.balanceFiat ?? null,
      })),
  );
  return MonthEndHoldingsSchema.parse([...tokens, ...positions]);
}

/**
 * The token holdings of one Safe from the Transaction Service, which has no
 * protocol positions.
 *
 * @throws {ZodError} when a balance does not fit the stored holding shape
 */
export function holdingsFromBalances(args: {
  balances: Array<Balance>;
  chain: Chain;
}): Array<MonthEndHolding> {
  const holdings = args.balances.map((balance) => {
    const token = balance.token ?? args.chain.nativeCurrency;
    return {
      chainId: args.chain.chainId,
      tokenAddress: balance.tokenAddress,
      fungibleId: null,
      type: PositionType.wallet,
      protocol: null,
      symbol: token.symbol,
      name: token.name,
      quantity: toQuantity(balance.balance, token.decimals),
      price: balance.fiatConversion,
      value: balance.fiatBalance,
    };
  });
  return MonthEndHoldingsSchema.parse(holdings);
}
