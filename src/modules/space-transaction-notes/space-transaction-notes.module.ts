// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgresDatabaseModuleV2 } from '#/datasources/db/v2/postgres-database.module';
import { KmsEncryptionModule } from '#/datasources/kms/kms-encryption.module';
import { SpaceTransactionNote } from '#/modules/space-transaction-notes/datasources/entities/space-transaction-note.entity.db';
import { SpaceTransactionNotesRepository } from '#/modules/space-transaction-notes/domain/space-transaction-notes.repository';
import { ISpaceTransactionNotesRepository } from '#/modules/space-transaction-notes/domain/space-transaction-notes.repository.interface';
import { SpaceAuditModule } from '#/modules/spaces/domain/audit/space-audit.module';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';

/**
 * Storage of Workspace notes on Safe transactions, encrypted under the
 * Workspace. No controllers: the note routes live in the transactions
 * module's Workspace controller, which reaches the notes through
 * {@link ISpaceTransactionNotesRepository}.
 */
@Module({
  imports: [
    PostgresDatabaseModuleV2,
    TypeOrmModule.forFeature([SpaceTransactionNote]),
    KmsEncryptionModule,
    SpaceAuditModule,
  ],
  providers: [
    SpaceEncryptionService,
    {
      provide: ISpaceTransactionNotesRepository,
      useClass: SpaceTransactionNotesRepository,
    },
  ],
  exports: [ISpaceTransactionNotesRepository],
})
export class SpaceTransactionNotesModule {}
