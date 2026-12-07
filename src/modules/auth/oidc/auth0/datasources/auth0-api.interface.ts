// SPDX-License-Identifier: FSL-1.1-MIT
import type { Auth0AuthenticationMethod } from '#/modules/auth/oidc/auth0/datasources/entities/auth0-authentication-method.entity';
import type { Auth0TokenResponse } from '#/modules/auth/oidc/auth0/datasources/entities/auth0-token-response.entity';
import type { Raw } from '#/validation/entities/raw.entity';

export const IAuth0Api = Symbol('IAuth0Api');

/**
 * Optional modifiers for the Auth0 `/authorize` request.
 *
 * An options object rather than positional flags: `enroll` and `elevate` are
 * both booleans, and transposing them would silently start the wrong flow.
 */
export type AuthorizationUrlOptions = {
  /** Auth0 connection name to route directly to a specific identity provider. */
  connection?: string;
  /** Request hosted enrollment of a new authenticator. */
  enroll?: boolean;
  /** Request step-up authentication: a fresh multi-factor challenge. */
  elevate?: boolean;
};

export interface IAuth0Api {
  /**
   * Builds the Auth0 authorization URL used to start the Authorization Code
   * Flow with PKCE (RFC 7636).
   *
   * @param state - Opaque anti-CSRF state value that will be echoed back by Auth0.
   * @param codeChallenge - S256 PKCE code challenge. Never pass the verifier
   *   here: it is a secret and must never appear in a URL.
   * @param options - Optional flow modifiers, see {@link AuthorizationUrlOptions}.
   * @returns The fully qualified Auth0 `/authorize` URL.
   */
  getAuthorizationUrl(
    state: string,
    codeChallenge: string,
    options?: AuthorizationUrlOptions,
  ): string;

  /**
   * Exchanges an OAuth 2.0 authorization code for Auth0 tokens.
   *
   * @param code - Authorization code received from the Auth0 callback.
   * @param codeVerifier - PKCE code verifier whose challenge was sent with the
   *   authorization request. Sent only in the token request body.
   * @returns The raw Auth0 token response.
   */
  exchangeAuthorizationCode(
    code: string,
    codeVerifier: string,
  ): Promise<Raw<Auth0TokenResponse>>;

  /**
   * Lists the MFA authentication methods (e.g. `totp`, `recovery-code`) of
   * the given user via the Auth0 Management API.
   *
   * @param extUserId - The Auth0 user identifier (`sub` claim).
   */
  listUserAuthenticationMethods(
    extUserId: string,
  ): Promise<Array<Auth0AuthenticationMethod>>;

  /**
   * Deletes a single MFA authentication method of the given user via the
   * Auth0 Management API.
   *
   * @param extUserId - The Auth0 user identifier (`sub` claim).
   * @param methodId - The authentication method identifier.
   */
  deleteUserAuthenticationMethod(
    extUserId: string,
    methodId: string,
  ): Promise<void>;
}
