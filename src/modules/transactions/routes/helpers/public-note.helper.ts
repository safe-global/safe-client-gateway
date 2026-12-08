// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import type { ProposeTransactionDto } from '#/modules/transactions/domain/entities/propose-transaction.dto.entity';

export const PUBLIC_NOTES_READ_ONLY_MESSAGE =
  'Public transaction notes are read-only and can no longer be added';

/** An `origin` whose JSON has a `note` with text: a blank note counts as none. */
const OriginWithNoteSchema = z
  .string()
  .transform((origin, ctx): unknown => {
    try {
      return JSON.parse(origin);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Origin is not JSON' });
      return z.NEVER;
    }
  })
  .pipe(z.object({ note: z.string().trim().min(1) }));

/**
 * Whether a proposal's `origin` carries a public note with text. An `origin`
 * that is not JSON carries none, as the note mapper reads it.
 */
export function hasPublicNote(origin: string): boolean {
  return OriginWithNoteSchema.safeParse(origin).success;
}

/** Whether a proposal carries a public note with text, on it or on its child. */
export function proposalHasPublicNote(
  proposal: ProposeTransactionDto,
): boolean {
  return (
    (proposal.origin !== null && hasPublicNote(proposal.origin)) ||
    !!proposal.nestedTransaction?.notes?.trim()
  );
}
