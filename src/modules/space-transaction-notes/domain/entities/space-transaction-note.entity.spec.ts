// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { WorkspaceNoteTextSchema } from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';

describe('WorkspaceNoteTextSchema', () => {
  it('trims surrounding whitespace', () => {
    expect(WorkspaceNoteTextSchema.parse('  Pay invoice 42  ')).toBe(
      'Pay invoice 42',
    );
  });

  it('accepts exactly 280 characters', () => {
    const note = faker.string.alpha({ length: 280 });

    expect(WorkspaceNoteTextSchema.parse(note)).toBe(note);
  });

  it('accepts a 280-character note that escaping lengthens past 280', () => {
    const prefix = faker.string.alpha({ length: 276 });

    expect(WorkspaceNoteTextSchema.parse(`${prefix} & b`)).toBe(
      `${prefix} &amp; b`,
    );
  });

  it('keeps line breaks', () => {
    expect(WorkspaceNoteTextSchema.parse('Invoice 42\nApproved by CFO')).toBe(
      'Invoice 42\nApproved by CFO',
    );
  });

  it('turns CRLF line breaks into LF and drops other control characters', () => {
    expect(
      WorkspaceNoteTextSchema.parse('Invoice\t42\r\nApproved by CFO'),
    ).toBe('Invoice42\nApproved by CFO');
  });

  it('rejects 281 characters', () => {
    const result = WorkspaceNoteTextSchema.safeParse(
      faker.string.alpha({ length: 281 }),
    );

    expect(result.success).toBe(false);
  });

  it('rejects a note that is empty after trimming', () => {
    const result = WorkspaceNoteTextSchema.safeParse('   ');

    expect(result.success).toBe(false);
  });

  it('strips markup tags, keeping their text', () => {
    expect(WorkspaceNoteTextSchema.parse('<b>Pay</b> invoice 42')).toBe(
      'Pay invoice 42',
    );
  });

  it('drops a script element with its content', () => {
    expect(
      WorkspaceNoteTextSchema.parse('<script>alert(1)</script>Pay invoice 42'),
    ).toBe('Pay invoice 42');
  });

  it('rejects a note that is empty once its markup is stripped', () => {
    const result = WorkspaceNoteTextSchema.safeParse(
      '<script>alert(1)</script>',
    );

    expect(result.success).toBe(false);
  });
});
