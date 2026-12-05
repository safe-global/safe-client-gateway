// SPDX-License-Identifier: FSL-1.1-MIT
import { formatUnits, parseUnits } from 'viem';
import { getNumberString } from '#/domain/common/utils/utils';
import type { Portfolio } from '#/modules/portfolio/domain/entities/portfolio.entity';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';

// The most decimals of common tokens, so no quantity or value loses digits.
const DECIMAL_SUM_SCALE = 18;

const DECIMAL_STRING = /^-?\d+(\.\d+)?$/;

/**
 * Adds decimal strings exactly, without the float error of adding Numbers.
 * Digits beyond 18 decimals are rounded. Callers pass validated decimal
 * strings only; an upstream value goes through {@link sumFiatBalances}.
 *
 * @param values - Decimal strings such as `"-1.5"`; a missing value counts as 0
 * @returns The sum as a decimal string
 * @throws on another notation, such as `1E-7`
 */
export function sumDecimalStrings(values: Array<string | undefined>): string {
  let sum = 0n;
  for (const value of values) {
    if (value !== undefined) {
      sum += parseUnits(value, DECIMAL_SUM_SCALE);
    }
  }
  return formatUnits(sum, DECIMAL_SUM_SCALE);
}

/**
 * Subtracts decimal strings exactly, as {@link sumDecimalStrings} adds them.
 *
 * @returns `minuend - subtrahend` as a decimal string
 */
export function subtractDecimalStrings(
  minuend: string,
  subtrahend: string,
): string {
  const negated = subtrahend.startsWith('-')
    ? subtrahend.slice(1)
    : `-${subtrahend}`;
  return sumDecimalStrings([minuend, negated]);
}

/**
 * Sums fiat balances as an upstream returns them. A null or non-numeric value
 * counts as 0; a number in another notation, such as `1E-7`, is converted.
 *
 * @param values - Fiat balances, such as the Transaction Service's
 * @returns The sum as a decimal string
 */
export function sumFiatBalances(values: Array<string | null>): string {
  return sumDecimalStrings(values.map(toDecimalString));
}

function toDecimalString(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }
  if (DECIMAL_STRING.test(value)) {
    return value;
  }
  const number = Number(value);
  return Number.isFinite(number) ? getNumberString(number) : undefined;
}

/** Fiat totals of a portfolio's rows: overall, per chain ID and per position type. */
export type PortfolioTotals = {
  total: string;
  byChain: Record<string, string>;
  byType: Record<string, string>;
};

/**
 * Sums the values of each group exactly.
 *
 * @param args.items - The items to group
 * @param args.getGroup - The group of an item
 * @param args.getValue - The decimal string of an item; undefined counts as 0
 * @returns The sum per group, in the order each group first appears
 */
export function sumDecimalStringsBy<T>(args: {
  items: Array<T>;
  getGroup: (item: T) => string;
  getValue: (item: T) => string | undefined;
}): Map<string, string> {
  const groups = new Map<string, Array<string | undefined>>();
  for (const item of args.items) {
    const group = args.getGroup(item);
    const values = groups.get(group);
    if (values) {
      values.push(args.getValue(item));
    } else {
      groups.set(group, [args.getValue(item)]);
    }
  }
  return new Map(
    [...groups].map(([group, values]) => [group, sumDecimalStrings(values)]),
  );
}

type FiatRow = { chainId: string; type: string; balanceFiat?: string };

/**
 * Sums every token and position row, the rows the Assets page lists, so every
 * route that values a Safe from the same portfolio shows the same number.
 *
 * @param portfolio - The token and position rows of a portfolio
 * @returns The exact sums, overall, per chain ID and per position type
 */
export function sumPortfolioRows(
  portfolio: Pick<Portfolio, 'tokenBalances' | 'positionBalances'>,
): PortfolioTotals {
  const tokenRows = portfolio.tokenBalances.map(
    (token): FiatRow => ({
      chainId: token.tokenInfo.chainId,
      type: PositionType.wallet,
      balanceFiat: token.balanceFiat,
    }),
  );
  const positionRows = portfolio.positionBalances
    .flatMap((app) => app.groups.flatMap(({ items }) => items))
    .map(
      (item): FiatRow => ({
        chainId: item.tokenInfo.chainId,
        type: item.type,
        balanceFiat: item.balanceFiat,
      }),
    );
  const rows = [...tokenRows, ...positionRows];
  const getValue = (row: FiatRow): string | undefined => row.balanceFiat;
  return {
    total: sumDecimalStrings(rows.map(getValue)),
    byChain: Object.fromEntries(
      sumDecimalStringsBy({
        items: rows,
        getGroup: (row) => row.chainId,
        getValue,
      }),
    ),
    byType: Object.fromEntries(
      sumDecimalStringsBy({
        items: rows,
        getGroup: (row) => row.type,
        getValue,
      }),
    ),
  };
}
