// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiPropertyOptional } from '@nestjs/swagger';
import type { z } from 'zod';
import {
  WORKSPACE_NOTE_MAX_LENGTH,
  WorkspaceNoteTextSchema,
} from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';
import { ProposeTransactionDto } from '#/modules/transactions/routes/entities/propose-transaction.dto.entity';
import { ProposeTransactionDtoSchema } from '#/modules/transactions/routes/entities/schemas/propose-transaction.dto.schema';

/** A proposal through a Workspace, with an optional Workspace note. */
export const SpaceProposeTransactionDtoSchema =
  ProposeTransactionDtoSchema.extend({
    workspaceNote: WorkspaceNoteTextSchema.nullish().default(null),
  });

export class SpaceProposeTransactionDto
  extends ProposeTransactionDto
  implements z.infer<typeof SpaceProposeTransactionDtoSchema>
{
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: WORKSPACE_NOTE_MAX_LENGTH,
    description:
      'A note readable by Workspace members only, saved on the transaction (on the child transaction of a nested proposal). Markup is stripped.',
  })
  workspaceNote!: string | null;
}
