// SPDX-License-Identifier: FSL-1.1-MIT
import type { AuthorizationUrlOptions } from '#/modules/auth/oidc/auth0/datasources/auth0-api.interface';
import type { Auth0AuthenticationMethod } from '#/modules/auth/oidc/auth0/datasources/entities/auth0-authentication-method.entity';
import type { Auth0Token } from '#/modules/auth/oidc/auth0/domain/entities/auth0-token.entity';

export const IAuth0Repository = Symbol('IAuth0Repository');

export interface IAuth0Repository {
  /**
   * Builds the Auth0 authorization URL used to start the Authorization Code
   * Flow with PKCE (RFC 7636).
   *
   * @param state - Opaque anti-CSRF state value that will be echoed back by Auth0.
   * @param codeChallenge - S256 PKCE code challenge (never the verifier).
   * @param options - Optional flow modifiers, see {@link AuthorizationUrlOptions}.
   * @returns The fully qualified Auth0 `/authorize` URL.
   */
  getAuthorizationUrl(
    state: string,
    codeChallenge: string,
    options?: AuthorizationUrlOptions,
  ): string;

  /**
   * Authenticates an Auth0 authorization code and returns the verified token claims.
   *
   * @param code - Authorization code received from the Auth0 callback.
   * @param codeVerifier - PKCE code verifier whose challenge was sent with the
   *   authorization request.
   * @returns The decoded Auth0 token with claims.
   */
  authenticateWithAuthorizationCode(
    code: string,
    codeVerifier: string,
  ): Promise<Auth0Token>;

  /**
   * Lists the MFA authentication methods (e.g. `totp`, `recovery-code`) of
   * the given Auth0 user.
   *
   * @param extUserId - The Auth0 user identifier (`sub` claim).
   */
  listUserAuthenticationMethods(
    extUserId: string,
  ): Promise<Array<Auth0AuthenticationMethod>>;

  /**
   * Deletes a single MFA authentication method of the given Auth0 user.
   *
   * @param extUserId - The Auth0 user identifier (`sub` claim).
   * @param methodId - The authentication method identifier.
   */
  deleteUserAuthenticationMethod(
    extUserId: string,
    methodId: string,
  ): Promise<void>;
}
