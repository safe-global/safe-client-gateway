// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { Builder, type IBuilder } from '#/__tests__/builder';
import { policyConfigurationBuilder } from '#/modules/policies/domain/entities/__tests__/policy-configuration.builder';
import {
  type PendingDelayedGuardPolicies,
  PendingDelayedGuardPoliciesStatus,
  type PendingImmediateGuardPolicies,
  PendingImmediateGuardPoliciesStatus,
  type PendingPolicyConfiguration,
} from '#/modules/policies/domain/entities/pending-policy.entity';
import type { PolicyConfiguration } from '#/modules/policies/domain/entities/policy-configuration.entity';
import { configurationRoot } from '#/modules/policies/domain/utils/policy-configuration-root.utils';
import { pendingTransactionOf } from '#/modules/policies/domain/utils/queued-calls.utils';
import { multisigTransactionBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';

/**
 * {@link configurations} as a guard item mapper reports them, before their
 * token metadata is filled in.
 */
export function withNullTokenMetadata(
  configurations: ReadonlyArray<PolicyConfiguration>,
): Array<PendingPolicyConfiguration> {
  return configurations.map((configuration) => ({
    ...configuration,
    tokenMetadata: null,
  }));
}

function safeRef(): PendingImmediateGuardPolicies['safe'] {
  return {
    chainId: faker.string.numeric({ length: { min: 1, max: 6 } }),
    address: getAddress(faker.finance.ethereumAddress()),
  };
}

export function pendingImmediateGuardPoliciesBuilder(): IBuilder<PendingImmediateGuardPolicies> {
  return new Builder<PendingImmediateGuardPolicies>()
    .with('kind', 'immediate-guard-policies')
    .with(
      'status',
      faker.helpers.arrayElement(
        Object.values(PendingImmediateGuardPoliciesStatus),
      ),
    )
    .with('safe', safeRef())
    .with('guard', getAddress(faker.finance.ethereumAddress()))
    .with(
      'configurations',
      withNullTokenMetadata([policyConfigurationBuilder().build()]),
    )
    .with(
      'transaction',
      pendingTransactionOf(multisigTransactionBuilder().build()),
    );
}

/**
 * A delayed change pending application on chain, with its configurations.
 */
export function pendingDelayedGuardPoliciesBuilder(): IBuilder<PendingDelayedGuardPolicies> {
  const configurations = [policyConfigurationBuilder().build()];
  const readyAt = faker.number.int({ min: 1_700_000_000, max: 1_900_000_000 });

  return new Builder<PendingDelayedGuardPolicies>()
    .with('kind', 'delayed-guard-policies')
    .with('status', PendingDelayedGuardPoliciesStatus.PendingApplication)
    .with('safe', safeRef())
    .with('guard', getAddress(faker.finance.ethereumAddress()))
    .with('root', configurationRoot(configurations))
    .with('configurations', withNullTokenMetadata(configurations))
    .with('requestedAt', readyAt - faker.number.int({ min: 60, max: 86_400 }))
    .with('readyAt', readyAt)
    .with('expiresAt', readyAt + faker.number.int({ min: 60, max: 86_400 }))
    .with('transaction', null)
    .with('createdAt', null);
}
