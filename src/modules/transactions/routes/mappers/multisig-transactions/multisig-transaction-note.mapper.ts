// SPDX-License-Identifier: FSL-1.1-MIT
import { Injectable } from '@nestjs/common';
import sanitizeHtml from 'sanitize-html';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';

@Injectable()
export class MultisigTransactionNoteMapper {
  /**
   * Extracts and sanitises a transaction note from a Safe transaction.
   *
   * The Safe Transaction Service does not expose a top-level `note` field.
   * Instead, if present, the note is encoded within the JSON `origin` string.
   * This helper parses that string and returns the note, or `null` if absent.
   *
   * @param {MultisigTransaction} transaction - The transaction to read the note of.
   * @returns {string | null} The extracted note string if available, otherwise `null`.
   */
  mapTxNote(transaction: MultisigTransaction): string | null {
    if (transaction.origin) {
      try {
        const origin = JSON.parse(transaction.origin);
        if (typeof origin.note === 'string') {
          return sanitizeHtml(origin.note as string, {
            allowedAttributes: {},
            allowedTags: [],
            allowedIframeHostnames: [],
          });
        }
      } catch {
        // Ignore, no note
      }
    }
    return null;
  }
}
