// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import type { ConflictType } from '#/modules/transactions/routes/entities/conflict-type.entity';
import { TransactionQueuedItem } from '#/modules/transactions/routes/entities/queued-items/transaction-queued-item.entity';
import type { Transaction } from '#/modules/transactions/routes/entities/transaction.entity';
import { WorkspaceNoteDto } from '#/modules/transactions/routes/entities/workspace-note.dto.entity';

/** A transaction of a Workspace queue, with its Workspace note. */
export class SpaceTransactionQueuedItem extends TransactionQueuedItem {
  @ApiProperty({
    type: WorkspaceNoteDto,
    nullable: true,
    description:
      'The Workspace note on this transaction, which only members of the Space can read. Not the public `transaction.note`.',
  })
  note: WorkspaceNoteDto | null;

  constructor(
    transaction: Transaction,
    conflictType: ConflictType,
    note: WorkspaceNoteDto | null,
  ) {
    super(transaction, conflictType);
    this.note = note;
  }
}
