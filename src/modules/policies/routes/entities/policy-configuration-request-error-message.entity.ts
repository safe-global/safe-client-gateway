// SPDX-License-Identifier: FSL-1.1-MIT
/** Why a policy configuration request is rejected: 422 when stored, 409 when discarded. */
export enum PolicyConfigurationRequestErrorMessage {
  UnknownTransaction = 'The Safe transaction is unknown for this Safe',
  Superseded = 'The Safe transaction can no longer be executed',
  HashMismatch = 'Invalid safeTxHash',
  NotRequestConfiguration = 'The Safe transaction does not request the configuration root',
  NotSafeGuard = "The Safe transaction does not target the Safe's policy guard",
  RootNotPending = 'The configuration root is not pending on the policy guard: it was never requested, or is already applied, invalidated or expired',
  NotSigned = 'The Safe transaction is not signed by an owner or proposed by a proposer of one',
  RootOnChain = 'The configuration root is pending or applied on the policy guard, so its configurations cannot be discarded',
  RootQueued = "The configuration root is requested by a transaction in the Safe's queue: reject or replace it before discarding the configurations",
}

/** The stable `code` of each rejection, which clients branch on instead of the message. */
export const POLICY_CONFIGURATION_REQUEST_ERROR_CODES = {
  [PolicyConfigurationRequestErrorMessage.UnknownTransaction]:
    'TRANSACTION_UNKNOWN',
  [PolicyConfigurationRequestErrorMessage.Superseded]: 'TRANSACTION_SUPERSEDED',
  [PolicyConfigurationRequestErrorMessage.HashMismatch]:
    'SAFE_TX_HASH_MISMATCH',
  [PolicyConfigurationRequestErrorMessage.NotRequestConfiguration]:
    'NOT_REQUEST_CONFIGURATION',
  [PolicyConfigurationRequestErrorMessage.NotSafeGuard]: 'NOT_SAFE_GUARD',
  [PolicyConfigurationRequestErrorMessage.RootNotPending]: 'ROOT_NOT_PENDING',
  [PolicyConfigurationRequestErrorMessage.NotSigned]: 'NOT_SIGNED',
  [PolicyConfigurationRequestErrorMessage.RootOnChain]: 'ROOT_ON_CHAIN',
  [PolicyConfigurationRequestErrorMessage.RootQueued]: 'ROOT_QUEUED',
} as const satisfies Record<PolicyConfigurationRequestErrorMessage, string>;

export type PolicyConfigurationRequestErrorCode =
  (typeof POLICY_CONFIGURATION_REQUEST_ERROR_CODES)[PolicyConfigurationRequestErrorMessage];
