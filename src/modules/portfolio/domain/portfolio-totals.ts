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
    sum += toUnits(value);
  }
  return formatUnits(sum, DECIMAL_SUM_SCALE);
}

function toUnits(value: string | undefined): bigint {
  return value === undefined ? 0n : parseUnits(value, DECIMAL_SUM_SCALE);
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

function addTo(sums: Map<string, bigint>, key: string, units: bigint): void {
  sums.set(key, (sums.get(key) ?? 0n) + units);
}

function formatSums(sums: Map<string, bigint>): Record<string, string> {
  return Object.fromEntries(
    [...sums].map(([key, units]) => [
      key,
      formatUnits(units, DECIMAL_SUM_SCALE),
    ]),
  );
}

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
  let total = 0n;
  const byChain = new Map<string, bigint>();
  const byType = new Map<string, bigint>();
  const add = (chainId: string, type: string, balanceFiat?: string): void => {
    const units = toUnits(balanceFiat);
    total += units;
    addTo(byChain, chainId, units);
    addTo(byType, type, units);
  };
  for (const token of portfolio.tokenBalances) {
    add(token.tokenInfo.chainId, PositionType.wallet, token.balanceFiat);
  }
  for (const app of portfolio.positionBalances) {
    for (const item of app.groups.flatMap(({ items }) => items)) {
      add(item.tokenInfo.chainId, item.type, item.balanceFiat);
    }
  }
  return {
    total: formatUnits(total, DECIMAL_SUM_SCALE),
    byChain: formatSums(byChain),
    byType: formatSums(byType),
  };
}
