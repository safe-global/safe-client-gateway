// SPDX-License-Identifier: FSL-1.1-MIT
import sanitizeHtml from 'sanitize-html';
import type { Address, Hex } from 'viem';
import { z } from 'zod';
import { RowSchema } from '#/datasources/db/v2/entities/row.entity';
import { sanitizeName } from '#/domain/common/schemas/name.schema';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { HexSchema } from '#/validation/entities/schemas/hex.schema';
import { UuidSchema } from '#/validation/entities/schemas/uuid.schema';

export const WORKSPACE_NOTE_MAX_LENGTH = 280;

/** A line break in a note as sent: LF, CRLF or a lone CR. */
const LINE_BREAK = /\r\n?|\n/;

/** How many transactions one notes lookup may name. */
export const MAX_SAFE_TX_HASHES_PER_NOTE_LOOKUP = 100;

/**
 * The text of a Workspace note, sanitised like the public transaction note:
 * markup stripped (a script with its content), as free text must be, then on
 * each line invisible characters dropped and the ends trimmed. Line breaks are
 * kept, as `\n`. At most 280 characters as sent, and not empty once
 * sanitised. `sanitizeHtml` escapes `&` and `<`, as it does for the public
 * note, so what is stored can be longer than what was sent.
 */
export const WorkspaceNoteTextSchema: z.ZodType<string> = z
  .string()
  .max(WORKSPACE_NOTE_MAX_LENGTH)
  .transform((value) =>
    sanitizeHtml(value, {
      allowedTags: [],
      allowedAttributes: {},
      allowedIframeHostnames: [],
    })
      .split(LINE_BREAK)
      .map(sanitizeName)
      .join('\n')
      .trim(),
  )
  .pipe(z.string().min(1));

/**
 * A Workspace note on one Safe transaction, decrypted. Rows are immutable,
 * hence no `updatedAt`. `safeTxHash` is lowercase.
 */
export const SpaceTransactionNoteSchema = RowSchema.omit({
  updatedAt: true,
}).extend({
  id: UuidSchema,
  spaceId: z.number().int(),
  chainId: z.string(),
  safeAddress: AddressSchema,
  safeTxHash: HexSchema,
  note: z.string(),
  createdBy: z.number().int(),
});

export type SpaceTransactionNote = z.infer<typeof SpaceTransactionNoteSchema>;

/**
 * A note as a lookup returns it: `note` is null when its text was not read,
 * `safeAddress` when its Safe was not.
 */
export const FoundSpaceTransactionNoteSchema =
  SpaceTransactionNoteSchema.extend({
    safeAddress: AddressSchema.nullable(),
    note: z.string().nullable(),
  });

export type FoundSpaceTransactionNote = z.infer<
  typeof FoundSpaceTransactionNoteSchema
>;

/** The transaction a note is written on. */
export type SpaceTransactionNoteTarget = {
  chainId: string;
  safeAddress: Address;
  safeTxHash: Hex;
};

/** The transaction fields of a note, as its audit events carry them. */
export const SpaceTransactionNoteTargetSchema = SpaceTransactionNoteSchema.pick(
  {
    chainId: true,
    safeAddress: true,
    safeTxHash: true,
  },
);

/**
 * The rows a note delete's `RETURNING` hands back, untyped and under their
 * column names. The address and hash are still encrypted.
 */
export const DeletedSpaceTransactionNoteRowsSchema = z.array(
  z.object({
    chain_id: z.string(),
    safe_address: z.string(),
    safe_tx_hash: z.string(),
  }),
);
