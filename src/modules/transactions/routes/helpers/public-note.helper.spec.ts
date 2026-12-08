// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  nestedTransactionDtoBuilder,
  proposeTransactionDtoBuilder,
} from '#/modules/transactions/routes/entities/__tests__/propose-transaction.dto.builder';
import {
  hasPublicNote,
  proposalHasPublicNote,
} from '#/modules/transactions/routes/helpers/public-note.helper';

function origin(fields: Record<string, unknown>): string {
  return JSON.stringify({
    name: faker.company.name(),
    url: faker.internet.url({ appendSlash: false }),
    ...fields,
  });
}

describe('hasPublicNote', () => {
  it('returns true for an origin whose note has text', () => {
    expect(hasPublicNote(origin({ note: faker.lorem.sentence() }))).toBe(true);
  });

  it.each([
    ['an empty note', { note: '' }],
    ['a whitespace-only note', { note: ' \n\t ' }],
    ['a null note', { note: null }],
    ['a non-string note', { note: faker.number.int() }],
    ['no note', {}],
  ])('returns false for an origin with %s', (_, fields) => {
    expect(hasPublicNote(origin(fields))).toBe(false);
  });

  it.each([
    ['is not JSON', faker.word.sample()],
    ['is a JSON string', JSON.stringify(faker.lorem.sentence())],
    ['is a JSON array', JSON.stringify([{ note: faker.lorem.sentence() }])],
  ])('returns false for an origin that %s', (_, value) => {
    expect(hasPublicNote(value)).toBe(false);
  });
});

describe('proposalHasPublicNote', () => {
  it('returns true for a proposal whose origin note has text', () => {
    const proposal = proposeTransactionDtoBuilder()
      .with('origin', origin({ note: faker.lorem.sentence() }))
      .build();

    expect(proposalHasPublicNote(proposal)).toBe(true);
  });

  it('returns true for a proposal whose child notes have text', () => {
    const proposal = proposeTransactionDtoBuilder()
      .with(
        'nestedTransaction',
        nestedTransactionDtoBuilder()
          .with('notes', faker.lorem.words(3))
          .build(),
      )
      .build();

    expect(proposalHasPublicNote(proposal)).toBe(true);
  });

  it.each([
    ['a null origin and no child', null, null],
    ['an origin without a note and no child', origin({}), null],
    ['a blank origin note and no child', origin({ note: ' ' }), null],
    [
      'a child with null notes',
      null,
      nestedTransactionDtoBuilder().with('notes', null).build(),
    ],
    [
      'a child with blank notes',
      null,
      nestedTransactionDtoBuilder().with('notes', ' \n\t ').build(),
    ],
  ])('returns false for a proposal with %s', (_, originValue, child) => {
    const proposal = proposeTransactionDtoBuilder()
      .with('origin', originValue)
      .with('nestedTransaction', child)
      .build();

    expect(proposalHasPublicNote(proposal)).toBe(false);
  });
});
