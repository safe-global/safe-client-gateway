// SPDX-License-Identifier: FSL-1.1-MIT

/** One key for an address on one chain, such as a Safe or a token. */
export function getChainAddressKey(args: {
  chainId: string;
  address: string;
}): string {
  return `${args.chainId}:${args.address}`;
}
