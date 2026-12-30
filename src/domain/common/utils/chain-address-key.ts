// SPDX-License-Identifier: FSL-1.1-MIT

export type ChainAddressKey = `${string}:${string}`;

/**
 * One key for an address on one chain, such as a Safe or a token. The address
 * is lower-cased, so a checksummed and a lower-case address give the same key.
 */
export function getChainAddressKey(args: {
  chainId: string;
  address: string;
}): ChainAddressKey {
  return `${args.chainId}:${args.address.toLowerCase()}`;
}
