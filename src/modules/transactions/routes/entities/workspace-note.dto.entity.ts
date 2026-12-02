// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import type { Hex } from 'viem';

/** Whether the Workspace note sent with a proposal was saved. */
export enum WorkspaceNoteStatus {
  Saved = 'SAVED',
  Failed = 'FAILED',
}

/**
 * A Workspace note as a member reads it. A hidden note is one whose text the
 * Workspace plan does not let its members read: only its existence shows.
 */
export class WorkspaceNoteDto {
  @ApiProperty()
  chainId!: string;
  @ApiProperty({ type: String })
  safeTxHash!: Hex;
  @ApiProperty({
    description:
      'True when the Workspace plan does not include notes: text, author, createdAt and deleteUntil are then null',
  })
  hidden!: boolean;
  @ApiProperty({ type: String, nullable: true })
  text!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null when the author is no longer an active member',
  })
  author!: string | null;
  @ApiProperty({ type: Date, nullable: true })
  createdAt!: Date | null;
  @ApiProperty({ description: 'True when the caller wrote the note' })
  isMine!: boolean;
  @ApiProperty({
    type: Date,
    nullable: true,
    description:
      'Until when the caller may delete the note: set only on their own note, while it can still be deleted',
  })
  deleteUntil!: Date | null;
}

export class WorkspaceNotesDto {
  @ApiProperty({ type: WorkspaceNoteDto, isArray: true })
  notes!: Array<WorkspaceNoteDto>;
}
