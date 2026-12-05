// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { MAX_SAFE_TX_HASHES_PER_NOTE_LOOKUP } from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';
import { HexSchema } from '#/validation/entities/schemas/hex.schema';

/** One 32-byte safeTxHash, in any casing, returned lowercase. */
export const WorkspaceNoteSafeTxHashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, { error: 'Invalid safeTxHash' })
  .transform((value) => value.toLowerCase())
  .pipe(HexSchema);

/**
 * A comma-separated list of 1 to {@link MAX_SAFE_TX_HASHES_PER_NOTE_LOOKUP}
 * safeTxHashes, returned lowercase and without duplicates.
 */
export const WorkspaceNotesSafeTxHashesSchema = z
  .string()
  .transform((value) => value.split(','))
  .pipe(
    z
      .array(WorkspaceNoteSafeTxHashSchema)
      .min(1)
      .max(MAX_SAFE_TX_HASHES_PER_NOTE_LOOKUP),
  )
  .transform((hashes) => [...new Set(hashes)]);
