// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  AbsoluteRedirectUrlSchema,
  RedirectUrlSchema,
} from '#/validation/entities/schemas/redirect-url.schema';

describe('RedirectUrlSchema', () => {
  it('should validate a relative path', () => {
    const path = `/${faker.word.noun()}`;
    const result = RedirectUrlSchema.safeParse(path);

    expect(result.success && result.data).toBe(path);
  });

  it('should validate an absolute URL', () => {
    const url = `${faker.internet.url({ appendSlash: false })}/${faker.word.noun()}`;
    const result = RedirectUrlSchema.safeParse(url);

    expect(result.success && result.data).toBe(url);
  });

  it('should allow undefined (optional)', () => {
    const result = RedirectUrlSchema.safeParse(undefined);

    expect(result.success && result.data).toBeUndefined();
  });

  it('should reject a string exceeding 2048 characters', () => {
    const longUrl = `${faker.internet.url({ appendSlash: false })}/${'a'.repeat(2048)}`;
    const result = RedirectUrlSchema.safeParse(longUrl);

    expect(result.success).toBe(false);
  });

  it('should accept a string of exactly 2048 characters', () => {
    const maxUrl = `/${'a'.repeat(2047)}`;
    const result = RedirectUrlSchema.safeParse(maxUrl);

    expect(result.success).toBe(true);
  });

  it.each(['\r', '\n', '\0', '\t', '\x1f', '\x7f'])(
    'should reject a string containing control character %j',
    (char) => {
      const url = `${faker.internet.url({ appendSlash: false })}/${char}injected`;
      const result = RedirectUrlSchema.safeParse(url);

      expect(result.success).toBe(false);
    },
  );

  it('should reject non-string types', () => {
    expect(RedirectUrlSchema.safeParse(faker.number.int()).success).toBe(false);
    expect(RedirectUrlSchema.safeParse(faker.datatype.boolean()).success).toBe(
      false,
    );
    expect(RedirectUrlSchema.safeParse({}).success).toBe(false);
  });
});

describe('AbsoluteRedirectUrlSchema', () => {
  const origin = faker.internet.url({ appendSlash: false });

  it.each([
    { kind: 'an origin', url: origin },
    { kind: 'a path', url: `${origin}/${faker.word.noun()}` },
    {
      kind: 'a query string',
      url: `${origin}/spaces/plans?spaceId=${faker.string.uuid()}`,
    },
    {
      kind: 'un-encoded placeholders in the query',
      url: `${origin}/spaces?spaceId={SPACE_ID}&sessionId={CHECKOUT_SESSION_ID}`,
    },
    {
      kind: 'percent-encoded characters',
      url: `${origin}/spaces?spaceId=%7BSPACE_ID%7D&next=%2Fhome%3Fa%3Db%20c`,
    },
    {
      kind: 'a fragment',
      url: `${origin}/spaces#${faker.word.noun()}`,
    },
    {
      kind: 'a loopback host with a port',
      url: `http://localhost:${faker.internet.port()}/spaces`,
    },
  ])('should accept a URL with $kind unchanged', ({ url }) => {
    const result = AbsoluteRedirectUrlSchema.safeParse(url);

    expect(result.success && result.data).toBe(url);
  });

  it.each([
    { length: 2048, isAccepted: true },
    { length: 2049, isAccepted: false },
  ])(
    'should bound the length: $length characters',
    ({ length, isAccepted }) => {
      const url = `${origin}/`.padEnd(length, 'a');

      expect(AbsoluteRedirectUrlSchema.safeParse(url).success).toBe(isAccepted);
    },
  );

  it.each(['\r', '\n', '\0', '\t', '\x1f', '\x7f'])(
    'should reject a URL ending with control character %j',
    (char) => {
      const result = AbsoluteRedirectUrlSchema.safeParse(`${origin}/${char}`);

      expect(result.success).toBe(false);
    },
  );

  it.each([
    { kind: 'undefined', value: undefined },
    { kind: 'null', value: null },
    { kind: 'an empty string', value: '' },
    { kind: 'a relative path', value: `/${faker.word.noun()}` },
    {
      kind: 'a protocol-relative URL',
      value: `//${faker.internet.domainName()}/`,
    },
    { kind: 'a bare word', value: faker.word.noun() },
  ])('should reject $kind', ({ value }) => {
    expect(AbsoluteRedirectUrlSchema.safeParse(value).success).toBe(false);
  });
});
