// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { hasPublicNote } from '#/modules/transactions/routes/helpers/public-note.helper';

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
