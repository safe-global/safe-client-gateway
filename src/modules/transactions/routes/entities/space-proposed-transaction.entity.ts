// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import { TransactionDetails } from '#/modules/transactions/routes/entities/transaction-details/transaction-details.entity';
import { WorkspaceNoteDto } from '#/modules/transactions/routes/entities/workspace-note.dto.entity';

/** A transaction proposed through a Workspace, with the note saved on it. */
export class SpaceProposedTransaction extends TransactionDetails {
  @ApiProperty({
    type: WorkspaceNoteDto,
    nullable: true,
    description:
      'The note saved with the proposal: null when none was sent, or when the transaction was proposed but its note could not be saved',
  })
  workspaceNote!: WorkspaceNoteDto | null;
}
