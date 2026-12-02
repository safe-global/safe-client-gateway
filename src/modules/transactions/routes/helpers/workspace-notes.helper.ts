// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address } from 'viem';

export function getSafeKey(chainId: string, address: Address): string {
  return `${chainId}:${address.toLowerCase()}`;
}
