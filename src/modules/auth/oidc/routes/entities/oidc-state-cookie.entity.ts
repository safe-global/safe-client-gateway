// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { PKCE_CODE_VERIFIER_LENGTH } from '#/modules/auth/utils/pkce.utils';

/**
 * `<state>.<codeVerifier>`: the state is a JWT (three base64url segments) and
 * the verifier is base64url, whose alphabet has no `.`, so the last `.` is the
 * separator. Only the exact verifier shape CGW generates is accepted.
 */
const OIDC_STATE_COOKIE_REGEX = new RegExp(
  `^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]{${PKCE_CODE_VERIFIER_LENGTH}}$`,
);

/**
 * The value of the HttpOnly OIDC state cookie set by the authorize route: the
 * signed OAuth `state` sent to the provider, plus the PKCE code verifier that
 * must never leave the gateway except in the token exchange.
 */
export const OidcStateCookieSchema = z
  .string()
  .regex(OIDC_STATE_COOKIE_REGEX)
  .transform((value) => {
    const separatorIndex = value.lastIndexOf('.');
    return {
      state: value.slice(0, separatorIndex),
      codeVerifier: value.slice(separatorIndex + 1),
    };
  });

export type OidcStateCookie = z.infer<typeof OidcStateCookieSchema>;

/**
 * Parses the OIDC state cookie into its state and PKCE code verifier.
 * Returns undefined when the cookie is absent or not in the expected format,
 * e.g. one holding an unsigned state, so the callback rejects it.
 */
export function parseOidcStateCookie(
  value: string | undefined,
): OidcStateCookie | undefined {
  const result = OidcStateCookieSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

export function serializeOidcStateCookie(cookie: OidcStateCookie): string {
  return `${cookie.state}.${cookie.codeVerifier}`;
}
