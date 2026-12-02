// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import { TransactionDetails } from '#/modules/transactions/routes/entities/transaction-details/transaction-details.entity';
import {
  WorkspaceNoteDto,
  WorkspaceNoteStatus,
} from '#/modules/transactions/routes/entities/workspace-note.dto.entity';

/** A transaction proposed through a Workspace, with its note's outcome. */
export class SpaceProposedTransaction extends TransactionDetails {
  @ApiProperty({
    type: WorkspaceNoteDto,
    nullable: true,
    description: 'The note saved with the proposal, null if none was',
  })
  workspaceNote!: WorkspaceNoteDto | null;
  @ApiProperty({
    enum: WorkspaceNoteStatus,
    nullable: true,
    description:
      'Null when no note was sent. FAILED means the transaction was proposed but its note was not saved.',
  })
  workspaceNoteStatus!: WorkspaceNoteStatus | null;
}

export type WorkspaceNoteOutcome = Pick<
  SpaceProposedTransaction,
  'workspaceNote' | 'workspaceNoteStatus'
>;
