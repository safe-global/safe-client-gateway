// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';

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
