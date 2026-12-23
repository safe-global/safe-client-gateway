// SPDX-License-Identifier: FSL-1.1-MIT

/** Why a sponsored relay was refused, as logged for monitoring. */
export enum SponsoredRelayDenialReason {
  SponsorshipDisabled = 'SPONSORSHIP_DISABLED',
  AlreadyInProgress = 'ALREADY_IN_PROGRESS',
  AddressLimitReached = 'ADDRESS_LIMIT_REACHED',
  ChainCapReached = 'CHAIN_CAP_REACHED',
}
