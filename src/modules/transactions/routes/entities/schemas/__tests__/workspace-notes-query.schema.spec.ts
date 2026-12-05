// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { safeTxHashBuilder } from '#/modules/space-transaction-notes/domain/entities/__tests__/space-transaction-note.builder';
import {
  WorkspaceNoteSafeTxHashSchema,
  WorkspaceNotesSafeTxHashesSchema,
} from '#/modules/transactions/routes/entities/schemas/workspace-notes-query.schema';

function upperCase(hash: string): string {
  return `0x${hash.slice(2).toUpperCase()}`;
}

describe('WorkspaceNoteSafeTxHashSchema', () => {
  it('lowercases a mixed-case 32-byte hash', () => {
    const hash = safeTxHashBuilder();

    expect(WorkspaceNoteSafeTxHashSchema.parse(upperCase(hash))).toBe(hash);
  });

  it('rejects a 31-byte hash', () => {
    const result = WorkspaceNoteSafeTxHashSchema.safeParse(
      `0x${faker.string.hexadecimal({ length: 62, prefix: '' })}`,
    );

    expect(result.success).toBe(false);
  });
});

describe('WorkspaceNotesSafeTxHashesSchema', () => {
  it('accepts and lowercases one hash', () => {
    const hash = safeTxHashBuilder();

    expect(
      WorkspaceNotesSafeTxHashesSchema.parse(upperCase(hash)),
    ).toStrictEqual([hash]);
  });

  it('deduplicates repeated hashes', () => {
    const first = safeTxHashBuilder();
    const second = safeTxHashBuilder();

    expect(
      WorkspaceNotesSafeTxHashesSchema.parse(
        [first, second, upperCase(first)].join(','),
      ),
    ).toStrictEqual([first, second]);
  });

  it('rejects an empty string', () => {
    expect(WorkspaceNotesSafeTxHashesSchema.safeParse('').success).toBe(false);
  });

  it('accepts 100 hashes', () => {
    const hashes = Array.from({ length: 100 }, () => safeTxHashBuilder());

    expect(
      WorkspaceNotesSafeTxHashesSchema.parse(hashes.join(',')),
    ).toHaveLength(100);
  });

  it('rejects 101 hashes', () => {
    const hashes = Array.from({ length: 101 }, () => safeTxHashBuilder());

    expect(
      WorkspaceNotesSafeTxHashesSchema.safeParse(hashes.join(',')).success,
    ).toBe(false);
  });

  it('rejects a malformed hash', () => {
    const result = WorkspaceNotesSafeTxHashesSchema.safeParse(
      [safeTxHashBuilder(), faker.word.noun()].join(','),
    );

    expect(result.success).toBe(false);
  });
});
