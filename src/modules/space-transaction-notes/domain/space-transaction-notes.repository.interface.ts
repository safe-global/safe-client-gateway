// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import type { Hex } from 'viem';
import type {
  FoundSpaceTransactionNote,
  SpaceTransactionNote,
  SpaceTransactionNoteTarget,
} from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';

export const ISpaceTransactionNotesRepository = Symbol(
  'ISpaceTransactionNotesRepository',
);

/**
 * Storage of Workspace notes. It checks nothing about the caller: membership,
 * the Safe being in the Workspace and the plan are the route service's.
 */
export interface ISpaceTransactionNotesRepository {
  /**
   * Writes the note on its transaction, with a `TRANSACTION_NOTE_CREATED`
   * audit event, in one transaction. A transaction already holding a note in
   * this space fails the write with a `UniqueConstraintError`.
   */
  create(args: {
    spaceId: number;
    spaceUuid: UUID;
    createdBy: number;
    note: string;
    target: SpaceTransactionNoteTarget;
  }): Promise<SpaceTransactionNote>;

  /**
   * The notes on these transactions in one space and chain, matched in any
   * casing and returned with the lowercased hash. Each encrypted field costs
   * a KMS call, so only what is asked for is decrypted: the text when
   * {@link args.withText}, otherwise `note` is null; the Safe when
   * {@link args.withSafeAddress}, otherwise `safeAddress` is null.
   */
  findByTransactions(args: {
    spaceId: number;
    chainId: string;
    safeTxHashes: ReadonlyArray<Hex>;
    withText: boolean;
    withSafeAddress: boolean;
  }): Promise<Array<FoundSpaceTransactionNote>>;

  /**
   * Deletes the note in this space, with a `TRANSACTION_NOTE_DELETED` audit
   * event, in one transaction. A note not in this space is left untouched.
   */
  delete(args: {
    spaceId: number;
    spaceUuid: UUID;
    actorUserId: number;
    id: SpaceTransactionNote['id'];
  }): Promise<void>;
}
