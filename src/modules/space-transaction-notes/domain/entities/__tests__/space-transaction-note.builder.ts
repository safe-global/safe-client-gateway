// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress, type Hex } from 'viem';
import { Builder, type IBuilder } from '#/__tests__/builder';
import type {
  SpaceTransactionNote,
  SpaceTransactionNoteTarget,
} from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

/** A lowercase 32-byte safeTxHash, as the notes repository stores and returns it. */
export function safeTxHashBuilder(): Hex {
  return `0x${faker.string.hexadecimal({ length: 64, prefix: '', casing: 'lower' })}`;
}

export function spaceTransactionNoteTargetBuilder(): IBuilder<SpaceTransactionNoteTarget> {
  return new Builder<SpaceTransactionNoteTarget>()
    .with('chainId', faker.string.numeric({ length: { min: 1, max: 6 } }))
    .with('safeAddress', getAddress(faker.finance.ethereumAddress()))
    .with('safeTxHash', safeTxHashBuilder());
}

export function spaceTransactionNoteBuilder(): IBuilder<SpaceTransactionNote> {
  return new Builder<SpaceTransactionNote>()
    .with('id', fakeUuid())
    .with('spaceId', faker.number.int({ min: 1, max: 1_000_000 }))
    .with('chainId', faker.string.numeric({ length: { min: 1, max: 6 } }))
    .with('safeAddress', getAddress(faker.finance.ethereumAddress()))
    .with('safeTxHash', safeTxHashBuilder())
    .with('note', faker.lorem.sentence())
    .with('createdBy', faker.number.int({ min: 1, max: 1_000_000 }))
    .with('createdAt', faker.date.recent());
}
