// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { Builder, type IBuilder } from '#/__tests__/builder';
import type { PolicyIndexerGuardEnforcedPolicy } from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';

export type RawIndexerGuardEnforcedPolicy = {
  chainId: number;
  safe: string;
  guard: string;
  target: string;
  selector: string;
  operation: string;
  kind: string;
  policy: string;
  state: unknown;
};

export function rawIndexerGuardEnforcedPolicyBuilder(): IBuilder<RawIndexerGuardEnforcedPolicy> {
  return (
    new Builder<RawIndexerGuardEnforcedPolicy>()
      .with('chainId', 11155111)
      .with('safe', getAddress(faker.finance.ethereumAddress()))
      .with('guard', getAddress(faker.finance.ethereumAddress()))
      .with('target', getAddress(faker.finance.ethereumAddress()))
      .with('selector', '0xa9059cbb')
      .with('operation', 'CALL')
      .with('kind', 'ERC20_TRANSFER')
      .with('policy', getAddress(faker.finance.ethereumAddress()))
      // An allowlist entry is an address plus how far its grant reaches.
      .with('state', {
        recipients: [
          {
            account: getAddress(faker.finance.ethereumAddress()),
            permission: 'ALWAYS',
          },
        ],
      })
  );
}

/**
 * A parsed guard binding, as a repository returns it.
 */
export function policyIndexerGuardEnforcedPolicyBuilder(): IBuilder<PolicyIndexerGuardEnforcedPolicy> {
  const raw = rawIndexerGuardEnforcedPolicyBuilder().build();
  const createdAt = faker.number.int({
    min: 1_700_000_000,
    max: 1_800_000_000,
  });

  return new Builder<PolicyIndexerGuardEnforcedPolicy>()
    .with('chainId', String(raw.chainId))
    .with('safe', getAddress(raw.safe))
    .with('guard', getAddress(raw.guard))
    .with('target', getAddress(raw.target))
    .with('selector', raw.selector as `0x${string}`)
    .with('operation', 'CALL')
    .with('kind', 'ERC20_TRANSFER')
    .with('policy', getAddress(raw.policy))
    .with('state', raw.state)
    .with('createdAt', createdAt)
    .with(
      'updatedAt',
      createdAt + faker.number.int({ min: 1, max: 1_000_000 }),
    );
}

export type RawIndexerPolicyConfirmation = {
  id: string;
  safe: string;
  guard: string;
  target: string;
  selector: string;
  operation: string;
  policy: string;
  kind: string;
  previousKind: string;
  blockTimestamp: string;
};

/**
 * A `PolicyConfirmed` event that first set {@link policy}, as the indexer serves
 * it.
 */
export function rawIndexerPolicyConfirmationBuilder(
  policy: RawIndexerGuardEnforcedPolicy,
): IBuilder<RawIndexerPolicyConfirmation> {
  const blockNumber = faker.number.int({ min: 1, max: 100_000_000 });
  const logIndex = faker.number.int({ min: 0, max: 500 });
  return new Builder<RawIndexerPolicyConfirmation>()
    .with('id', `${policy.chainId}_${blockNumber}_${logIndex}`)
    .with('safe', policy.safe)
    .with('guard', policy.guard)
    .with('target', policy.target)
    .with('selector', policy.selector)
    .with('operation', policy.operation)
    .with('policy', policy.policy)
    .with('kind', policy.kind)
    .with('previousKind', 'NONE')
    .with(
      'blockTimestamp',
      String(faker.number.int({ min: 1_700_000_000, max: 1_800_000_000 })),
    );
}
