// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { type Address, getAddress, type Hex } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import { SafeDecoder } from '#/modules/contracts/domain/decoders/safe-decoder.helper';
import { IEntitlementEnforcement } from '#/modules/entitlements/domain/entitlement-enforcement.interface';
import { FeatureNotGrantedError } from '#/modules/entitlements/domain/errors/feature-not-granted.error';
import type {
  FoundSpaceTransactionNote,
  SpaceTransactionNote,
  SpaceTransactionNoteTarget,
} from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';
import { ISpaceTransactionNotesRepository } from '#/modules/space-transaction-notes/domain/space-transaction-notes.repository.interface';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import {
  assertMember,
  assertSafeInSpace,
} from '#/modules/spaces/domain/space-assert.utils';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { WORKSPACE_NOTES_FEATURE } from '#/modules/transactions/routes/constants';
import type { QueuedItem } from '#/modules/transactions/routes/entities/queued-item.entity';
import { SpaceTransactionQueuedItem } from '#/modules/transactions/routes/entities/queued-items/space-transaction-queued-item.entity';
import { TransactionQueuedItem } from '#/modules/transactions/routes/entities/queued-items/transaction-queued-item.entity';
import type { SpaceProposeTransactionDto } from '#/modules/transactions/routes/entities/space-propose-transaction.dto.entity';
import type { SpaceProposedTransaction } from '#/modules/transactions/routes/entities/space-proposed-transaction.entity';
import type { SpaceQueueItems } from '#/modules/transactions/routes/entities/space-queued-item-page.entity';
import type {
  WorkspaceNoteDto,
  WorkspaceNotesDto,
} from '#/modules/transactions/routes/entities/workspace-note.dto.entity';
import { getWorkspaceNoteTarget } from '#/modules/transactions/routes/helpers/workspace-note-target.helper';
import {
  getQueuedSafeTxHash,
  getQueuedSafeTxHashesByChain,
  getSafeKey,
  getTransactionKey,
} from '#/modules/transactions/routes/helpers/workspace-notes.helper';
import { TransactionsService } from '#/modules/transactions/routes/transactions.service';
import { MemberEncryptionService } from '#/modules/users/domain/members/member-encryption.service';
import { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';

/**
 * Workspace notes: a note readable by the members of a Workspace only, written
 * with a proposal, read beside the transactions it is on and deleted by its
 * author for a short while. Every entry point checks membership first.
 */
@Injectable()
export class SpaceTransactionNotesService {
  private readonly isEnabled: boolean;
  private readonly deleteWindowMs: number;

  public constructor(
    @Inject(IMembersRepository)
    private readonly membersRepository: IMembersRepository,
    @Inject(ISpaceSafesRepository)
    private readonly spaceSafesRepository: ISpaceSafesRepository,
    @Inject(ISpacesRepository)
    private readonly spacesRepository: ISpacesRepository,
    @Inject(IEntitlementEnforcement)
    private readonly entitlementEnforcement: IEntitlementEnforcement,
    @Inject(ISpaceTransactionNotesRepository)
    private readonly notesRepository: ISpaceTransactionNotesRepository,
    private readonly transactionsService: TransactionsService,
    private readonly safeDecoder: SafeDecoder,
    private readonly memberEncryptionService: MemberEncryptionService,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {
    this.isEnabled = this.configurationService.getOrThrow<boolean>(
      'features.workspaceNotes',
    );
    this.deleteWindowMs =
      this.configurationService.getOrThrow<number>(
        'spaces.transactionNotes.deleteWindowSeconds',
      ) * 1_000;
  }

  /**
   * Proposes a transaction and saves its Workspace note. Every check runs
   * before the proposal; once it is proposed, a note that fails to save is
   * returned as a null `workspaceNote`, not as an error.
   */
  public async propose(args: {
    spaceId: Space['id'];
    chainId: string;
    safeAddress: Address;
    dto: SpaceProposeTransactionDto;
    authPayload: AuthPayload;
  }): Promise<SpaceProposedTransaction> {
    const userId = await this.assertActiveMember(args);
    // The note never travels upstream, nor into the proposal log.
    const { workspaceNote, ...proposeTransactionDto } = args.dto;
    const target = getWorkspaceNoteTarget({
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      proposal: proposeTransactionDto,
      safeDecoder: this.safeDecoder,
    });
    await assertSafeInSpace(this.spaceSafesRepository, {
      spaceId: args.spaceId,
      chainId: target.chainId,
      address: target.safeAddress,
    });
    if (workspaceNote) {
      await this.assertNoteWritable({ spaceId: args.spaceId, target });
    }

    await this.transactionsService.submitProposal({
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      proposeTransactionDto,
    });

    const savedNote = workspaceNote
      ? await this.saveNote({
          spaceId: args.spaceId,
          userId,
          note: workspaceNote,
          target,
        })
      : null;
    const details =
      await this.transactionsService.getProposedTransactionDetails({
        chainId: args.chainId,
        safeAddress: args.safeAddress,
        safeTxHash: proposeTransactionDto.safeTxHash,
      });
    return { ...details, workspaceNote: savedNote };
  }

  /**
   * The notes on these transactions, of Safes still in the Workspace. Their
   * text is read only when the plan includes notes; otherwise they are hidden.
   */
  public async findNotes(args: {
    spaceId: Space['id'];
    chainId: string;
    safeTxHashes: Array<Hex>;
    authPayload: AuthPayload;
  }): Promise<WorkspaceNotesDto> {
    const userId = await this.assertActiveMember(args);
    const [withText, spaceSafes] = await Promise.all([
      this.isNotesGranted(args.spaceId),
      this.spaceSafesRepository.findBySpaceId(args.spaceId),
    ]);
    const found = await this.notesRepository.findByTransactions({
      spaceId: args.spaceId,
      chainId: args.chainId,
      safeTxHashes: args.safeTxHashes,
      withText,
    });
    const safesInSpace = new Set(
      spaceSafes.map(({ chainId, address }) => getSafeKey(chainId, address)),
    );
    const notes = found.filter((note) =>
      safesInSpace.has(getSafeKey(note.chainId, note.safeAddress)),
    );
    return {
      notes: await this.toNoteDtos({ spaceId: args.spaceId, userId, notes }),
    };
  }

  /**
   * Deletes the note on this transaction. Only its author may, and only
   * within the delete window.
   */
  public async deleteNote(args: {
    spaceId: Space['id'];
    chainId: string;
    safeTxHash: Hex;
    authPayload: AuthPayload;
  }): Promise<void> {
    const userId = await this.assertActiveMember(args);
    const [note] = await this.notesRepository.findByTransactions({
      spaceId: args.spaceId,
      chainId: args.chainId,
      safeTxHashes: [args.safeTxHash],
      withText: false,
    });
    if (!note) {
      throw new HttpExceptionNoLog(
        'This transaction has no Workspace note',
        HttpStatus.NOT_FOUND,
      );
    }
    await assertSafeInSpace(this.spaceSafesRepository, {
      spaceId: args.spaceId,
      chainId: note.chainId,
      address: note.safeAddress,
    });
    await this.entitlementEnforcement.assertFeatureGranted({
      spaceId: args.spaceId,
      featureKey: WORKSPACE_NOTES_FEATURE,
    });
    if (note.createdBy !== userId) {
      throw new HttpExceptionNoLog(
        'Only its author can delete a Workspace note',
        HttpStatus.FORBIDDEN,
      );
    }
    if (Date.now() > note.createdAt.getTime() + this.deleteWindowMs) {
      throw new HttpExceptionNoLog(
        'This Workspace note can no longer be deleted',
        HttpStatus.FORBIDDEN,
      );
    }

    const spaceUuid = await this.spacesRepository.findUuidById(args.spaceId);
    await this.notesRepository.delete({
      spaceId: args.spaceId,
      spaceUuid,
      actorUserId: userId,
      id: note.id,
    });
  }

  /**
   * Puts each queued transaction's note beside it, null when it has none or
   * notes are off. The caller has already been checked as a member of the
   * space.
   */
  public async attachToQueue(args: {
    spaceId: Space['id'];
    userId: number;
    results: SpaceQueueItems;
  }): Promise<SpaceQueueItems> {
    const notesByTransaction = await this.findQueueNotes(args);

    const results: SpaceQueueItems = {};
    for (const [safeAddress, itemsByChain] of Object.entries(args.results)) {
      const withNotes: SpaceQueueItems[Address] = {};
      for (const [chainId, items] of Object.entries(itemsByChain)) {
        withNotes[chainId] = items.map((item) =>
          this.withNote({ item, chainId, notesByTransaction }),
        );
      }
      results[getAddress(safeAddress)] = withNotes;
    }
    return results;
  }

  /** A queued transaction with its note, or null; any other item as it is. */
  private withNote(args: {
    item: QueuedItem;
    chainId: string;
    notesByTransaction: Map<string, WorkspaceNoteDto>;
  }): QueuedItem {
    if (!(args.item instanceof TransactionQueuedItem)) {
      return args.item;
    }
    const safeTxHash = getQueuedSafeTxHash(args.item);
    const note = safeTxHash
      ? args.notesByTransaction.get(getTransactionKey(args.chainId, safeTxHash))
      : undefined;
    return new SpaceTransactionQueuedItem(
      args.item.transaction,
      args.item.conflictType,
      note ?? null,
    );
  }

  /**
   * The notes of the queued transactions, by transaction. A failure leaves
   * the queue without notes rather than failing it: it is logged, without any
   * note text.
   */
  private async findQueueNotes(args: {
    spaceId: Space['id'];
    userId: number;
    results: SpaceQueueItems;
  }): Promise<Map<string, WorkspaceNoteDto>> {
    if (!this.isEnabled) {
      return new Map();
    }
    const safeTxHashesByChain = getQueuedSafeTxHashesByChain(args.results);
    if (safeTxHashesByChain.size === 0) {
      return new Map();
    }

    try {
      const withText = await this.isNotesGranted(args.spaceId);
      const found = await Promise.all(
        Array.from(safeTxHashesByChain, ([chainId, safeTxHashes]) =>
          this.notesRepository.findByTransactions({
            spaceId: args.spaceId,
            chainId,
            safeTxHashes,
            withText,
          }),
        ),
      );
      const notes = await this.toNoteDtos({
        spaceId: args.spaceId,
        userId: args.userId,
        notes: found.flat(),
      });
      return new Map(
        notes.map((note) => [
          getTransactionKey(note.chainId, note.safeTxHash),
          note,
        ]),
      );
    } catch (error) {
      this.loggingService.error({
        message: 'Workspace notes not attached to the queue',
        spaceId: args.spaceId,
        error: asError(error).message,
      });
      return new Map();
    }
  }

  /** The one gate every entry point opens with: an active member. */
  private async assertActiveMember(args: {
    spaceId: Space['id'];
    authPayload: AuthPayload;
  }): Promise<number> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertMember(this.membersRepository, args.spaceId, userId);
    return userId;
  }

  /** Reads hide a note's text, rather than fail, without the plan feature. */
  private async isNotesGranted(spaceId: Space['id']): Promise<boolean> {
    try {
      await this.entitlementEnforcement.assertFeatureGranted({
        spaceId,
        featureKey: WORKSPACE_NOTES_FEATURE,
      });
      return true;
    } catch (error) {
      if (error instanceof FeatureNotGrantedError) {
        return false;
      }
      throw error;
    }
  }

  /** Rejects a plan without notes, and a transaction that already has one. */
  private async assertNoteWritable(args: {
    spaceId: Space['id'];
    target: SpaceTransactionNoteTarget;
  }): Promise<void> {
    await this.entitlementEnforcement.assertFeatureGranted({
      spaceId: args.spaceId,
      featureKey: WORKSPACE_NOTES_FEATURE,
    });
    const existing = await this.notesRepository.findByTransactions({
      spaceId: args.spaceId,
      chainId: args.target.chainId,
      safeTxHashes: [args.target.safeTxHash],
      withText: false,
    });
    if (existing.length > 0) {
      throw new HttpExceptionNoLog(
        'This transaction already has a Workspace note',
        HttpStatus.CONFLICT,
      );
    }
  }

  /**
   * Saves the note of a transaction already proposed: a failure, such as
   * another note written meanwhile, is logged without the note's text and
   * returned as null.
   */
  private async saveNote(args: {
    spaceId: Space['id'];
    userId: number;
    note: string;
    target: SpaceTransactionNoteTarget;
  }): Promise<WorkspaceNoteDto | null> {
    let saved: SpaceTransactionNote;
    try {
      const spaceUuid = await this.spacesRepository.findUuidById(args.spaceId);
      saved = await this.notesRepository.create({
        spaceId: args.spaceId,
        spaceUuid,
        createdBy: args.userId,
        note: args.note,
        target: args.target,
      });
    } catch (error) {
      this.loggingService.error({
        message: 'Workspace note not saved after its proposal',
        spaceId: args.spaceId,
        chainId: args.target.chainId,
        safeTxHash: args.target.safeTxHash,
        error: asError(error).message,
      });
      return null;
    }

    const [workspaceNote] = await this.toNoteDtos({
      spaceId: args.spaceId,
      userId: args.userId,
      notes: [saved],
    });
    return workspaceNote;
  }

  private async toNoteDtos(args: {
    spaceId: Space['id'];
    userId: number;
    notes: Array<FoundSpaceTransactionNote>;
  }): Promise<Array<WorkspaceNoteDto>> {
    const authorNames = await this.getAuthorNames({
      spaceId: args.spaceId,
      userIds: args.notes
        .filter(({ note }) => note !== null)
        .map(({ createdBy }) => createdBy),
    });
    return args.notes.map((note) =>
      this.toNoteDto({ note, userId: args.userId, authorNames }),
    );
  }

  /** The names of the authors still active members of the space. */
  private async getAuthorNames(args: {
    spaceId: Space['id'];
    userIds: Array<number>;
  }): Promise<Map<number, string>> {
    const userIds = Array.from(new Set(args.userIds));
    if (userIds.length === 0) {
      return new Map();
    }
    const members = await this.membersRepository.find({
      where: {
        space: { id: args.spaceId },
        user: { id: In(userIds) },
        status: 'ACTIVE',
      },
      relations: { user: true },
      select: { id: true, name: true, alias: true, user: { id: true } },
    });
    const decrypted = await this.memberEncryptionService.decryptMembers(
      args.spaceId,
      members,
    );
    return new Map(decrypted.map(({ user, name }) => [user.id, name]));
  }

  private toNoteDto(args: {
    note: FoundSpaceTransactionNote;
    userId: number;
    authorNames: Map<number, string>;
  }): WorkspaceNoteDto {
    const { note } = args;
    if (note.note === null) {
      return {
        chainId: note.chainId,
        safeTxHash: note.safeTxHash,
        hidden: true,
        text: null,
        author: null,
        createdAt: null,
        isMine: false,
      };
    }

    return {
      chainId: note.chainId,
      safeTxHash: note.safeTxHash,
      hidden: false,
      text: note.note,
      author: args.authorNames.get(note.createdBy) ?? null,
      createdAt: note.createdAt,
      isMine: note.createdBy === args.userId,
    };
  }
}
