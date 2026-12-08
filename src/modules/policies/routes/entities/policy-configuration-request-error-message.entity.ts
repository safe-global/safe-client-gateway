// SPDX-License-Identifier: FSL-1.1-MIT
/** Why a policy configuration request is rejected with a 422. */
export enum PolicyConfigurationRequestErrorMessage {
  UnknownTransaction = 'The Safe transaction is unknown for this Safe',
  Superseded = 'The Safe transaction can no longer be executed',
  HashMismatch = 'Invalid safeTxHash',
  NotRequestConfiguration = 'The Safe transaction does not request the configuration root',
  NotSafeGuard = "The Safe transaction does not target the Safe's policy guard",
  RootNotPending = 'The configuration root is not pending on the policy guard: it was never requested, or is already applied, invalidated or expired',
  NotSigned = 'The Safe transaction is not signed by an owner or proposed by a proposer of one',
}
