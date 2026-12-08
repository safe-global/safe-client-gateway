// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  OidcStateCookieSchema,
  parseOidcStateCookie,
  serializeOidcStateCookie,
} from '#/modules/auth/oidc/routes/entities/oidc-state-cookie.entity';
import { createPkcePair } from '#/modules/auth/utils/pkce.utils';

function fakeState(): string {
  return Buffer.from(
    JSON.stringify({
      csrf: faker.string.hexadecimal({
        length: 64,
        casing: 'lower',
        prefix: '',
      }),
    }),
  ).toString('base64url');
}

function fakeCodeVerifier(): string {
  return createPkcePair().codeVerifier;
}

describe('OidcStateCookieSchema', () => {
  it('should round-trip a serialized state cookie', () => {
    const cookie = { state: fakeState(), codeVerifier: fakeCodeVerifier() };

    const result = OidcStateCookieSchema.safeParse(
      serializeOidcStateCookie(cookie),
    );

    expect(result.success && result.data).toEqual(cookie);
  });

  it('should reject a cookie without a code verifier', () => {
    const result = OidcStateCookieSchema.safeParse(fakeState());

    expect(result.success).toBe(false);
  });

  it('should reject a cookie with an empty code verifier', () => {
    const result = OidcStateCookieSchema.safeParse(`${fakeState()}.`);

    expect(result.success).toBe(false);
  });

  it('should reject a cookie with an empty state', () => {
    const result = OidcStateCookieSchema.safeParse(`.${fakeCodeVerifier()}`);

    expect(result.success).toBe(false);
  });

  it.each([42, 44])(
    'should reject a code verifier of %i characters',
    (length) => {
      const codeVerifier = faker.string.alphanumeric(length);

      const result = OidcStateCookieSchema.safeParse(
        `${fakeState()}.${codeVerifier}`,
      );

      expect(result.success).toBe(false);
    },
  );

  it.each(['=', '+', '/', '.'])(
    'should reject a code verifier containing "%s"',
    (character) => {
      const codeVerifier = `${faker.string.alphanumeric(42)}${character}`;

      const result = OidcStateCookieSchema.safeParse(
        `${fakeState()}.${codeVerifier}`,
      );

      expect(result.success).toBe(false);
    },
  );

  it('should reject a cookie with more than one separator', () => {
    const result = OidcStateCookieSchema.safeParse(
      `${fakeState()}.${fakeState()}.${fakeCodeVerifier()}`,
    );

    expect(result.success).toBe(false);
  });

  it('should reject a missing cookie', () => {
    const result = OidcStateCookieSchema.safeParse(undefined);

    expect(result.success).toBe(false);
  });
});

describe('parseOidcStateCookie', () => {
  it('should return the state and code verifier of a valid cookie', () => {
    const cookie = { state: fakeState(), codeVerifier: fakeCodeVerifier() };

    expect(parseOidcStateCookie(serializeOidcStateCookie(cookie))).toEqual(
      cookie,
    );
  });

  it('should return undefined for a cookie without a code verifier', () => {
    expect(parseOidcStateCookie(fakeState())).toBeUndefined();
  });

  it('should return undefined for a missing cookie', () => {
    expect(parseOidcStateCookie(undefined)).toBeUndefined();
  });
});
