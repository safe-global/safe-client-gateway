// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import type { JwtPayloadWithClaims } from '#/datasources/jwt/jwt-claims.entity';
import type { IAuthRepository } from '#/modules/auth/domain/auth.repository.interface';
import {
  type AuthPayloadDto,
  AuthPayloadDtoSchema,
  AuthPayloadWithClaimsDtoSchema,
} from '#/modules/auth/domain/entities/auth-payload.entity';
import {
  type OidcState,
  OidcStateSchema,
  OidcStateTokenPayloadSchema,
} from '#/modules/auth/domain/entities/oidc-state.entity';

@Injectable()
export class AuthRepository implements IAuthRepository {
  /** Keeps OAuth state tokens and session tokens from verifying as each other. */
  private static readonly OIDC_STATE_AUDIENCE = 'oidc-state';

  constructor(
    @Inject(IJwtService)
    private readonly jwtService: IJwtService,
  ) {}

  signToken<T extends AuthPayloadDto>(
    payload: T,
    options?: {
      exp?: Date;
      nbf?: Date;
      iat?: Date;
    },
  ): string {
    const authPayloadDto = AuthPayloadDtoSchema.parse(payload);
    return this.jwtService.sign({
      ...authPayloadDto,
      exp: options?.exp,
      nbf: options?.nbf,
      iat: options?.iat,
    });
  }

  verifyToken(accessToken: string): AuthPayloadDto {
    const payload = this.jwtService.verify(accessToken);
    return AuthPayloadDtoSchema.parse(payload);
  }

  decodeToken(accessToken: string): JwtPayloadWithClaims<AuthPayloadDto> {
    const decoded = this.jwtService.decode(accessToken);
    return AuthPayloadWithClaimsDtoSchema.parse(decoded);
  }

  decodeTokenWithoutVerification(
    accessToken: string,
  ): JwtPayloadWithClaims<AuthPayloadDto> | null {
    const decoded = this.jwtService.decodeWithoutVerification(accessToken);
    if (!decoded) {
      return null;
    }
    return AuthPayloadWithClaimsDtoSchema.parse(decoded);
  }

  signOidcState(state: OidcState, options: { iat: Date; exp: Date }): string {
    return this.jwtService.sign({
      ...OidcStateSchema.parse(state),
      aud: AuthRepository.OIDC_STATE_AUDIENCE,
      iat: options.iat,
      exp: options.exp,
    });
  }

  verifyOidcState(stateToken: string): OidcState {
    const payload = this.jwtService.verify(stateToken, {
      audience: AuthRepository.OIDC_STATE_AUDIENCE,
    });
    return OidcStateTokenPayloadSchema.parse(payload);
  }
}
