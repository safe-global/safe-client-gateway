// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress, keccak256, toHex } from 'viem';
import { Builder, type IBuilder } from '#/__tests__/builder';
import type {
  PolicyIndexerConfigurationRoot,
  PolicyIndexerRootConfigured,
  PolicyIndexerRootEvent,
} from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';

export type RawIndexerConfigurationRoot = {
  chainId: number;
  safe: string;
  guard: string;
  root: string;
  readyAt: string;
  expiresAt: string;
  status: string;
};

/**
 * A configuration root as the indexer serves it. Pending by default.
 */
export function rawIndexerConfigurationRootBuilder(): IBuilder<RawIndexerConfigurationRoot> {
  const readyAt = Math.floor(faker.date.future().getTime() / 1_000);
  return new Builder<RawIndexerConfigurationRoot>()
    .with('chainId', 11155111)
    .with('safe', getAddress(faker.finance.ethereumAddress()))
    .with('guard', getAddress(faker.finance.ethereumAddress()))
    .with('root', keccak256(toHex(faker.string.alphanumeric(32))))
    .with('readyAt', String(readyAt))
    .with(
      'expiresAt',
      String(readyAt + faker.number.int({ min: 1, max: 1_000_000 })),
    )
    .with('status', 'PENDING');
}

/**
 * A parsed configuration root, as a repository returns it. Pending by default.
 */
export function policyIndexerConfigurationRootBuilder(): IBuilder<PolicyIndexerConfigurationRoot> {
  const readyAt = Math.floor(faker.date.future().getTime() / 1_000);
  return new Builder<PolicyIndexerConfigurationRoot>()
    .with('chainId', faker.string.numeric({ length: { min: 1, max: 6 } }))
    .with('safe', getAddress(faker.finance.ethereumAddress()))
    .with('guard', getAddress(faker.finance.ethereumAddress()))
    .with('root', keccak256(toHex(faker.string.alphanumeric(32))))
    .with('readyAt', readyAt)
    .with('expiresAt', readyAt + faker.number.int({ min: 1, max: 1_000_000 }))
    .with('status', 'PENDING')
    .with(
      'requestedAt',
      readyAt - faker.number.int({ min: 1, max: 1_000_000 }),
    );
}

export type RawIndexerRootRequest = {
  id: string;
  safe: string;
  guard: string;
  root: string;
  timestamp: string;
  blockTimestamp: string;
};

/**
 * The `RootConfigured` event that set {@link root}'s `readyAt`, as the indexer
 * serves it.
 */
export function rawIndexerRootRequestBuilder(
  root: RawIndexerConfigurationRoot,
): IBuilder<RawIndexerRootRequest> {
  const blockNumber = faker.number.int({ min: 1, max: 100_000_000 });
  const logIndex = faker.number.int({ min: 0, max: 500 });
  return new Builder<RawIndexerRootRequest>()
    .with('id', `${root.chainId}_${blockNumber}_${logIndex}`)
    .with('safe', root.safe)
    .with('guard', root.guard)
    .with('root', root.root)
    .with('timestamp', root.readyAt)
    .with(
      'blockTimestamp',
      String(
        Number(root.readyAt) - faker.number.int({ min: 1, max: 1_000_000 }),
      ),
    );
}

export type RawIndexerRootEvent = {
  id: string;
  safe: string;
  guard: string;
  root: string;
  blockNumber: number;
  logIndex: number;
  blockTimestamp: string;
  transactionHash: string;
};

/**
 * A `RootApplied` or `RootInvalidated` of {@link root}, as the indexer serves
 * it. See {@link rawIndexerRootConfiguredBuilder} for a `RootConfigured`.
 */
export function rawIndexerRootEventBuilder(
  root: RawIndexerConfigurationRoot,
): IBuilder<RawIndexerRootEvent> {
  const blockNumber = faker.number.int({ min: 1, max: 100_000_000 });
  const logIndex = faker.number.int({ min: 0, max: 500 });
  return new Builder<RawIndexerRootEvent>()
    .with('id', `${root.chainId}_${blockNumber}_${logIndex}`)
    .with('safe', root.safe)
    .with('guard', root.guard)
    .with('root', root.root)
    .with('blockNumber', blockNumber)
    .with('logIndex', logIndex)
    .with(
      'blockTimestamp',
      String(Math.floor(faker.date.recent().getTime() / 1_000)),
    )
    .with(
      'transactionHash',
      faker.string.hexadecimal({ length: 64, casing: 'lower' }),
    );
}

export type RawIndexerRootConfigured = RawIndexerRootEvent & {
  timestamp: string;
};

/** The `RootConfigured` of {@link root} that set its `readyAt`, with its transaction. */
export function rawIndexerRootConfiguredBuilder(
  root: RawIndexerConfigurationRoot,
): IBuilder<RawIndexerRootConfigured> {
  const event = rawIndexerRootEventBuilder(root).build();
  return new Builder<RawIndexerRootConfigured>()
    .with('id', event.id)
    .with('safe', event.safe)
    .with('guard', event.guard)
    .with('root', event.root)
    .with('blockNumber', event.blockNumber)
    .with('logIndex', event.logIndex)
    .with('blockTimestamp', event.blockTimestamp)
    .with('transactionHash', event.transactionHash)
    .with('timestamp', root.readyAt);
}

/** A parsed `RootApplied` or `RootInvalidated`, as a repository returns it. */
export function policyIndexerRootEventBuilder(): IBuilder<PolicyIndexerRootEvent> {
  return new Builder<PolicyIndexerRootEvent>()
    .with('chainId', faker.string.numeric({ length: { min: 1, max: 6 } }))
    .with('safe', getAddress(faker.finance.ethereumAddress()))
    .with('guard', getAddress(faker.finance.ethereumAddress()))
    .with('root', keccak256(toHex(faker.string.alphanumeric(32))))
    .with('blockNumber', faker.number.int({ min: 1, max: 100_000_000 }))
    .with('logIndex', faker.number.int({ min: 0, max: 500 }))
    .with('executedAt', Math.floor(faker.date.recent().getTime() / 1_000))
    .with(
      'transactionHash',
      faker.string.hexadecimal({
        length: 64,
        casing: 'lower',
      }) as `0x${string}`,
    );
}

/** A parsed `RootConfigured`, as a repository returns it. */
export function policyIndexerRootConfiguredBuilder(): IBuilder<PolicyIndexerRootConfigured> {
  const event = policyIndexerRootEventBuilder().build();
  return new Builder<PolicyIndexerRootConfigured>()
    .with('chainId', event.chainId)
    .with('safe', event.safe)
    .with('guard', event.guard)
    .with('root', event.root)
    .with('blockNumber', event.blockNumber)
    .with('logIndex', event.logIndex)
    .with('executedAt', event.executedAt)
    .with('transactionHash', event.transactionHash)
    .with(
      'readyAt',
      event.executedAt + faker.number.int({ min: 1, max: 1_000_000 }),
    );
}
