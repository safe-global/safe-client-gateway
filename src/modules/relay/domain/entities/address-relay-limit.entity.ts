// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address } from 'viem';

/** How many sponsored relays an address may use in its window. */
export type AddressRelayLimit = {
  address: Address;
  limit: number;
};

/** An address limit with the relays used of it, counting the current one. */
export type AddressRelayUsage = AddressRelayLimit & {
  count: number;
};

/** The address limits one sponsored relay is reserved against on a chain. */
export type SponsoredRelayReservation = {
  chainId: string;
  limits: ReadonlyArray<AddressRelayLimit>;
  windowSeconds: number;
};
