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
  createdAt: string;
};

function unixSeconds(): number {
  return faker.number.int({ min: 1_700_000_000, max: 1_800_000_000 });
}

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
      .with('createdAt', String(unixSeconds()))
  );
}

/**
 * A parsed guard binding, as a repository returns it.
 */
export function policyIndexerGuardEnforcedPolicyBuilder(): IBuilder<PolicyIndexerGuardEnforcedPolicy> {
  const raw = rawIndexerGuardEnforcedPolicyBuilder().build();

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
    .with('createdAt', Number(raw.createdAt))
    .with('updatedAt', unixSeconds());
}

export type RawIndexerGuardPolicyChange = {
  chainId: number;
  safe: string;
  guard: string;
  kind: string;
  changedAt: string;
};

/** The last change of the kind of {@link policy}, as the indexer serves it. */
export function rawIndexerGuardPolicyChangeBuilder(
  policy: RawIndexerGuardEnforcedPolicy,
): IBuilder<RawIndexerGuardPolicyChange> {
  return new Builder<RawIndexerGuardPolicyChange>()
    .with('chainId', policy.chainId)
    .with('safe', policy.safe)
    .with('guard', policy.guard)
    .with('kind', policy.kind)
    .with('changedAt', String(unixSeconds()));
}
