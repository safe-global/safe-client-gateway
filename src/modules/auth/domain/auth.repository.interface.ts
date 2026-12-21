// SPDX-License-Identifier: FSL-1.1-MIT

import type { JwtPayloadWithClaims as AuthPayloadWithClaims } from '#/datasources/jwt/jwt-claims.entity';
import type { AuthPayloadDto } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { OidcState } from '#/modules/auth/domain/entities/oidc-state.entity';

export const IAuthRepository = Symbol('IAuthRepository');

export interface IAuthRepository {
  signToken<T extends AuthPayloadDto>(
    payload: T,
    options?: {
      exp?: Date;
      nbf?: Date;
      iat?: Date;
    },
  ): string;

  verifyToken(accessToken: string): AuthPayloadDto;

  decodeToken(accessToken: string): AuthPayloadWithClaims<AuthPayloadDto>;

  decodeTokenWithoutVerification(
    accessToken: string,
  ): AuthPayloadWithClaims<AuthPayloadDto> | null;

  signOidcState(state: OidcState, options: { iat: Date; exp: Date }): string;

  /**
   * @throws When the state token is malformed, tampered with, expired or not
   *   an OIDC state token.
   */
  verifyOidcState(stateToken: string): OidcState;
}
