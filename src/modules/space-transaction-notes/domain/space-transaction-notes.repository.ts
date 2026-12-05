// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { type FindOptionsWhere, IsNull } from 'typeorm';
import type { Hex } from 'viem';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { isUniqueConstraintError } from '#/datasources/errors/helpers/is-unique-constraint-error.helper';
import { UniqueConstraintError } from '#/datasources/errors/unique-constraint-error';
import { SpaceTransactionNote as DbSpaceTransactionNote } from '#/modules/space-transaction-notes/datasources/entities/space-transaction-note.entity.db';
import {
  DeletedSpaceTransactionNoteRowsSchema,
  type FoundSpaceTransactionNote,
  FoundSpaceTransactionNoteSchema,
  type SpaceTransactionNote,
  SpaceTransactionNoteSchema,
  type SpaceTransactionNoteTarget,
  SpaceTransactionNoteTargetSchema,
} from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';
import type { ISpaceTransactionNotesRepository } from '#/modules/space-transaction-notes/domain/space-transaction-notes.repository.interface';
import { SpaceAuditEventType } from '#/modules/spaces/domain/audit/entities/space-audit-event.entity';
import { ISpaceAuditRepository } from '#/modules/spaces/domain/audit/space-audit.repository.interface';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';
import { HexSchema } from '#/validation/entities/schemas/hex.schema';

@Injectable()
export class SpaceTransactionNotesRepository
  implements ISpaceTransactionNotesRepository
{
  public constructor(
    @Inject(PostgresDatabaseService)
    private readonly db: PostgresDatabaseService,
    @Inject(SpaceEncryptionService)
    private readonly spaceEncryptionService: SpaceEncryptionService,
    @Inject(ISpaceAuditRepository)
    private readonly spaceAuditRepository: ISpaceAuditRepository,
  ) {}

  public async create(args: {
    spaceId: number;
    spaceUuid: UUID;
    createdBy: number;
    note: string;
    target: SpaceTransactionNoteTarget;
  }): Promise<SpaceTransactionNote> {
    const target = {
      ...args.target,
      safeTxHash: this.lowercase(args.target.safeTxHash),
    };
    const encrypted = await this.spaceEncryptionService.encryptTransactionNote(
      args.spaceId,
      {
        safeAddress: target.safeAddress,
        safeTxHash: target.safeTxHash,
        note: args.note,
      },
    );

    return await this.db.transaction(async (manager) => {
      const {
        generatedMaps: [generated],
      } = await manager
        .getRepository(DbSpaceTransactionNote)
        .insert({
          spaceId: args.spaceId,
          chainId: target.chainId,
          safeAddress: encrypted.safeAddress,
          safeTxHash: encrypted.safeTxHash,
          safeTxHashIndex: encrypted.safeTxHashIndex,
          note: encrypted.note,
          createdBy: args.createdBy,
        })
        .catch((error: unknown) => {
          // The detail names the hash or its index, so it is left out.
          if (isUniqueConstraintError(error)) {
            throw new UniqueConstraintError(
              'This transaction already has a Workspace note',
            );
          }
          throw error;
        });

      const note = SpaceTransactionNoteSchema.parse({
        id: generated.id,
        createdAt: generated.createdAt,
        spaceId: args.spaceId,
        chainId: target.chainId,
        safeAddress: target.safeAddress,
        safeTxHash: target.safeTxHash,
        note: args.note,
        createdBy: args.createdBy,
      });
      await this.spaceAuditRepository.record(manager, {
        spaceId: args.spaceId,
        spaceUuid: args.spaceUuid,
        actorUserId: args.createdBy,
        eventType: SpaceAuditEventType.TRANSACTION_NOTE_CREATED,
        payload: SpaceTransactionNoteTargetSchema.parse(note),
      });
      return note;
    });
  }

  public async findByTransactions(args: {
    spaceId: number;
    chainId: string;
    safeTxHashes: ReadonlyArray<Hex>;
    withText: boolean;
    withSafeAddress: boolean;
  }): Promise<Array<FoundSpaceTransactionNote>> {
    // Keyed by blind index (or plaintext hash), as rows store it.
    const requested = new Map(
      args.safeTxHashes.map((safeTxHash) => {
        const hash = this.lowercase(safeTxHash);
        const index =
          this.spaceEncryptionService.transactionNoteHashIndex(hash);
        return [index ?? hash, { hash, index }];
      }),
    );
    // An empty `where` list would match every row.
    if (requested.size === 0) {
      return [];
    }

    const repository = await this.db.getRepository(DbSpaceTransactionNote);
    const rows = await repository.find({
      select: {
        id: true,
        spaceId: true,
        chainId: true,
        safeTxHash: true,
        safeTxHashIndex: true,
        // Neither is even loaded when it will not be read.
        safeAddress: args.withSafeAddress,
        note: args.withText,
        createdBy: true,
        createdAt: true,
      },
      where: [...requested.values()].map(({ hash, index }) =>
        this.hashMatch({
          spaceId: args.spaceId,
          chainId: args.chainId,
          safeTxHash: hash,
          safeTxHashIndex: index,
        }),
      ),
    });

    return await Promise.all(
      rows.flatMap((row) => {
        const match = requested.get(row.safeTxHashIndex ?? row.safeTxHash);
        return match
          ? [this.toFoundNote({ row, safeTxHash: match.hash, ...args })]
          : [];
      }),
    );
  }

  public async delete(args: {
    spaceId: number;
    spaceUuid: UUID;
    actorUserId: number;
    id: SpaceTransactionNote['id'];
  }): Promise<void> {
    await this.db.transaction(async (manager) => {
      // TypeORM types `raw` as `any`; it is read as `unknown` and parsed.
      const { raw }: { raw: unknown } = await manager
        .createQueryBuilder()
        .delete()
        .from(DbSpaceTransactionNote)
        .where({ spaceId: args.spaceId, id: args.id })
        .returning(['chainId', 'safeAddress', 'safeTxHash'])
        .execute();
      // `id` is the primary key, so at most one row; none if nothing matched.
      const [row] = DeletedSpaceTransactionNoteRowsSchema.parse(raw);
      if (!row) {
        return;
      }

      const [safeAddress, safeTxHash] = await Promise.all([
        this.spaceEncryptionService.decryptTransactionNoteSafeAddress(
          args.spaceId,
          row.safe_address,
        ),
        this.spaceEncryptionService.decryptTransactionNoteHash(
          args.spaceId,
          row.safe_tx_hash,
        ),
      ]);
      await this.spaceAuditRepository.record(manager, {
        spaceId: args.spaceId,
        spaceUuid: args.spaceUuid,
        actorUserId: args.actorUserId,
        eventType: SpaceAuditEventType.TRANSACTION_NOTE_DELETED,
        payload: SpaceTransactionNoteTargetSchema.parse({
          chainId: row.chain_id,
          safeAddress,
          safeTxHash,
        }),
      });
    });
  }

  private async toFoundNote(args: {
    row: DbSpaceTransactionNote;
    safeTxHash: Hex;
    withText: boolean;
    withSafeAddress: boolean;
  }): Promise<FoundSpaceTransactionNote> {
    const { row } = args;
    const [safeAddress, note] = await Promise.all([
      args.withSafeAddress
        ? this.spaceEncryptionService.decryptTransactionNoteSafeAddress(
            row.spaceId,
            row.safeAddress,
          )
        : null,
      args.withText
        ? this.spaceEncryptionService.decryptTransactionNoteText(
            row.spaceId,
            row.note,
          )
        : null,
    ]);
    return FoundSpaceTransactionNoteSchema.parse({
      id: row.id,
      spaceId: row.spaceId,
      chainId: row.chainId,
      safeAddress,
      safeTxHash: args.safeTxHash,
      note,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
    });
  }

  /**
   * Matches the note on one transaction in one space. Encryption disabled:
   * the hash is plaintext and the index NULL. Otherwise only the blind index
   * can be compared.
   */
  private hashMatch(args: {
    spaceId: number;
    chainId: string;
    safeTxHash: Hex;
    safeTxHashIndex: string | null;
  }): FindOptionsWhere<DbSpaceTransactionNote> {
    return args.safeTxHashIndex === null
      ? {
          spaceId: args.spaceId,
          chainId: args.chainId,
          safeTxHashIndex: IsNull(),
          safeTxHash: args.safeTxHash,
        }
      : {
          spaceId: args.spaceId,
          chainId: args.chainId,
          safeTxHashIndex: args.safeTxHashIndex,
        };
  }

  /** Hashes are stored, indexed and compared in lower case. */
  private lowercase(safeTxHash: Hex): Hex {
    return HexSchema.parse(safeTxHash.toLowerCase());
  }
}
