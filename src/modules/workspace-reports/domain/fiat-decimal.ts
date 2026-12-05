// SPDX-License-Identifier: FSL-1.1-MIT

/**
 * Exact arithmetic on fiat decimal strings (`FiatStringSchema`: plain decimal,
 * may be negative), so summing many rows never drifts the way floats do.
 */

const FIAT_DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

type ScaledDecimal = { units: bigint; scale: number };

function parse(value: string): ScaledDecimal {
  const match = FIAT_DECIMAL.exec(value);
  if (!match) {
    throw new Error(`Not a fiat decimal: ${value}`);
  }
  const [, sign, integer, fraction = ''] = match;
  const units = BigInt(`${integer}${fraction}`);
  return { units: sign ? -units : units, scale: fraction.length };
}

function rescale(value: ScaledDecimal, scale: number): bigint {
  return value.units * 10n ** BigInt(scale - value.scale);
}

function format(units: bigint, scale: number): string {
  const digits = (units < 0n ? -units : units)
    .toString()
    .padStart(scale + 1, '0');
  const integer = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, '');
  const sign = units < 0n ? '-' : '';
  return fraction ? `${sign}${integer}.${fraction}` : `${sign}${integer}`;
}

/** The exact sum of {@link values}, as a plain decimal string; `"0"` when empty. */
export function sumFiat(values: ReadonlyArray<string>): string {
  const parsed = values.map(parse);
  const scale = Math.max(0, ...parsed.map((value) => value.scale));
  const total = parsed.reduce((sum, value) => sum + rescale(value, scale), 0n);
  return format(total, scale);
}

/** Negative when {@link a} is less than {@link b}, positive when greater, 0 when equal. */
export function compareFiat(a: string, b: string): number {
  const [left, right] = [parse(a), parse(b)];
  const scale = Math.max(left.scale, right.scale);
  const difference = rescale(left, scale) - rescale(right, scale);
  if (difference === 0n) {
    return 0;
  }
  return difference < 0n ? -1 : 1;
}
