// SPDX-License-Identifier: FSL-1.1-MIT

import { createHash } from 'node:crypto';
import { faker } from '@faker-js/faker';
import {
  ForbiddenException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { ILoggingService } from '#/logging/logging.interface';
import type { IAuthRepository } from '#/modules/auth/domain/auth.repository.interface';
import { oidcAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { oidcStateBuilder } from '#/modules/auth/domain/entities/__tests__/oidc-state.builder';
import {
  AuthMethod,
  AuthPayload,
} from '#/modules/auth/domain/entities/auth-payload.entity';
import type { IAuth0Repository } from '#/modules/auth/oidc/auth0/domain/auth0.repository.interface';
import { auth0TokenBuilder } from '#/modules/auth/oidc/auth0/domain/entities/__tests__/auth0-token.entity.builder';
import { OidcAuthService } from '#/modules/auth/oidc/routes/oidc-auth.service';
import type { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import { fakeEmailAddress } from '#/validation/entities/schemas/__tests__/email-address.builder';

const authRepositoryMock = {
  signToken: vi.fn(),
  verifyToken: vi.fn(),
  decodeToken: vi.fn(),
  signOidcState: vi.fn(),
  verifyOidcState: vi.fn(),
} as MockedObject<IAuthRepository>;

const usersRepositoryMock = {
  findOrCreateByExtUserIdAndEmail: vi.fn(),
  findOneOrFail: vi.fn(),
  findEmailById: vi.fn(),
} as MockedObject<IUsersRepository>;

const loggingServiceMock: MockedObject<ILoggingService> = {
  info: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
};

const auth0RepositoryMock = {
  getAuthorizationUrl: vi.fn(),
  authenticateWithAuthorizationCode: vi.fn(),
  listUserAuthenticationMethods: vi.fn(),
  deleteUserAuthenticationMethod: vi.fn(),
} as MockedObject<IAuth0Repository>;

function getS256CodeChallenge(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier).digest('base64url');
}

describe('OidcAuthService', () => {
  let target: OidcAuthService;
  let maxValidityPeriodInSeconds: number;
  let stateTtlMs: number;
  let postLoginRedirectUri: string;
  let codeVerifier: string;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();

    codeVerifier = faker.string.alphanumeric(43);

    maxValidityPeriodInSeconds = faker.number.int({ min: 3600, max: 86400 });
    stateTtlMs = faker.number.int({ min: 60_000, max: 300_000 });
    postLoginRedirectUri = faker.internet.url();

    const fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set(
      'auth.maxValidityPeriodSeconds',
      maxValidityPeriodInSeconds,
    );
    fakeConfigurationService.set('auth.stateTtlMs', stateTtlMs);
    fakeConfigurationService.set(
      'auth.postLoginRedirectUri',
      postLoginRedirectUri,
    );
    fakeConfigurationService.set('application.isProduction', false);

    target = new OidcAuthService(
      authRepositoryMock,
      fakeConfigurationService,
      usersRepositoryMock,
      auth0RepositoryMock,
      loggingServiceMock,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('authenticateWithOidc', () => {
    it('should return an access token with expiration time from OIDC token', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const extUserId = `auth0|${faker.string.uuid()}`;
      const userId = faker.number.int();
      const email = fakeEmailAddress();
      const exp = new Date(
        now.getTime() + (maxValidityPeriodInSeconds - 60) * 1_000,
      );
      const nbf = new Date(now.getTime() - 60_000);
      const iat = new Date(now.getTime() - 30_000);
      const accessToken = faker.string.alphanumeric(64);

      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: extUserId,
        email,
        email_verified: true,
        exp,
        nbf,
        iat,
      });
      usersRepositoryMock.findOrCreateByExtUserIdAndEmail.mockResolvedValue(
        userId,
      );
      authRepositoryMock.signToken.mockReturnValue(accessToken);

      const code = faker.string.alphanumeric(32);
      const result = await target.authenticateWithOidc(code, codeVerifier);

      expect(result).toEqual(expect.objectContaining({ accessToken }));
      expect(
        auth0RepositoryMock.authenticateWithAuthorizationCode,
      ).toHaveBeenCalledWith(code, codeVerifier);
      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        expect.objectContaining({
          auth_method: AuthMethod.Oidc,
          sub: userId.toString(),
        }),
        {
          nbf,
          exp,
          iat,
        },
      );
      expect(
        usersRepositoryMock.findOrCreateByExtUserIdAndEmail,
      ).toHaveBeenCalledWith(extUserId, email);
    });

    it('should use max expiration time when OIDC token has no exp', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const extUserId = `auth0|${faker.string.uuid()}`;
      const userId = faker.number.int();
      const email = fakeEmailAddress();
      const accessToken = faker.string.alphanumeric(64);

      const maxExpiration = new Date(
        now.getTime() + maxValidityPeriodInSeconds * 1_000,
      );

      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: extUserId,
        email,
        email_verified: true,
        exp: undefined,
        nbf: undefined,
        iat: undefined,
      });
      usersRepositoryMock.findOrCreateByExtUserIdAndEmail.mockResolvedValue(
        userId,
      );
      authRepositoryMock.signToken.mockReturnValue(accessToken);

      const result = await target.authenticateWithOidc(
        faker.string.alphanumeric(32),
        codeVerifier,
      );

      expect(result).toEqual(expect.objectContaining({ accessToken }));
      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        expect.objectContaining({
          auth_method: AuthMethod.Oidc,
          sub: userId.toString(),
        }),
        {
          nbf: undefined,
          exp: maxExpiration,
          iat: new Date(),
        },
      );
      expect(
        usersRepositoryMock.findOrCreateByExtUserIdAndEmail,
      ).toHaveBeenCalledWith(extUserId, email);
    });

    it('should pass a verified email when finding or creating the user', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const extUserId = `auth0|${faker.string.uuid()}`;
      const userId = faker.number.int();
      const email = fakeEmailAddress();

      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: extUserId,
        email,
        email_verified: true,
        exp: new Date(now.getTime() + 3600 * 1_000),
        nbf: undefined,
        iat: undefined,
      });
      usersRepositoryMock.findOrCreateByExtUserIdAndEmail.mockResolvedValue(
        userId,
      );
      authRepositoryMock.signToken.mockReturnValue('token');

      await target.authenticateWithOidc(
        faker.string.alphanumeric(32),
        codeVerifier,
      );

      expect(
        usersRepositoryMock.findOrCreateByExtUserIdAndEmail,
      ).toHaveBeenCalledWith(extUserId, email);
    });

    it('should throw UnauthorizedException when the email is not verified', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const extUserId = `auth0|${faker.string.uuid()}`;
      const email = fakeEmailAddress();

      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: extUserId,
        email,
        email_verified: false,
        exp: new Date(now.getTime() + 3600 * 1_000),
        nbf: undefined,
        iat: undefined,
      });

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
        ),
      ).rejects.toThrow(UnauthorizedException);

      expect(
        usersRepositoryMock.findOrCreateByExtUserIdAndEmail,
      ).not.toHaveBeenCalled();
      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    it('should throw UnauthorizedException when email_verified is undefined', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const extUserId = `auth0|${faker.string.uuid()}`;
      const email = fakeEmailAddress();

      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: extUserId,
        email,
        exp: new Date(now.getTime() + 3600 * 1_000),
        nbf: undefined,
        iat: undefined,
      });

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException when the email claim is missing', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const extUserId = `auth0|${faker.string.uuid()}`;

      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: extUserId,
        email_verified: true,
        exp: new Date(now.getTime() + 3600 * 1_000),
        nbf: undefined,
        iat: undefined,
      });

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
        ),
      ).rejects.toThrow(UnauthorizedException);

      expect(
        usersRepositoryMock.findOrCreateByExtUserIdAndEmail,
      ).not.toHaveBeenCalled();
    });

    it('should propagate errors from finding or creating the user with email', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const extUserId = `auth0|${faker.string.uuid()}`;
      const email = fakeEmailAddress();
      const error = new Error('Database connection failed');

      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: extUserId,
        email,
        email_verified: true,
        exp: new Date(now.getTime() + 3600 * 1_000),
        nbf: undefined,
        iat: undefined,
      });
      usersRepositoryMock.findOrCreateByExtUserIdAndEmail.mockRejectedValue(
        error,
      );

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
        ),
      ).rejects.toThrow(error);

      expect(
        usersRepositoryMock.findOrCreateByExtUserIdAndEmail,
      ).toHaveBeenCalledWith(extUserId, email);
      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException when exp exceeds max', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const extUserId = `auth0|${faker.string.uuid()}`;
      const exp = new Date(
        now.getTime() + (maxValidityPeriodInSeconds + 60) * 1_000,
      );

      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: extUserId,
        email: fakeEmailAddress(),
        email_verified: true,
        exp,
        nbf: undefined,
        iat: undefined,
      });

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(
        usersRepositoryMock.findOrCreateByExtUserIdAndEmail,
      ).not.toHaveBeenCalled();
      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    it('should not throw when exp equals max validity', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const extUserId = `auth0|${faker.string.uuid()}`;
      const userId = faker.number.int();
      const email = fakeEmailAddress();
      const exp = new Date(now.getTime() + maxValidityPeriodInSeconds * 1_000);

      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: extUserId,
        email,
        email_verified: true,
        exp,
        nbf: undefined,
        iat: undefined,
      });
      usersRepositoryMock.findOrCreateByExtUserIdAndEmail.mockResolvedValue(
        userId,
      );
      authRepositoryMock.signToken.mockReturnValue('token');

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
        ),
      ).resolves.toEqual(expect.objectContaining({ accessToken: 'token' }));
    });

    it('should propagate errors from authenticateWithAuthorizationCode', async () => {
      const error = new Error('Auth0 exchange failed');
      auth0RepositoryMock.authenticateWithAuthorizationCode.mockRejectedValue(
        error,
      );

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
        ),
      ).rejects.toThrow(error);

      expect(
        usersRepositoryMock.findOrCreateByExtUserIdAndEmail,
      ).not.toHaveBeenCalled();
      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    it('should propagate errors from findOrCreateByExtUserIdAndEmail', async () => {
      const now = new Date();
      vi.setSystemTime(now);

      const extUserId = `auth0|${faker.string.uuid()}`;
      const email = fakeEmailAddress();

      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: extUserId,
        email,
        email_verified: true,
        exp: new Date(now.getTime() + 3600 * 1_000),
        nbf: undefined,
        iat: undefined,
      });
      const error = new Error('Database connection failed');
      usersRepositoryMock.findOrCreateByExtUserIdAndEmail.mockRejectedValue(
        error,
      );

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
        ),
      ).rejects.toThrow(error);

      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });
  });

  describe('step-up authentication', () => {
    const arrange = (amr: Array<string> | undefined): void => {
      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue(
        auth0TokenBuilder().with('amr', amr).build(),
      );
      usersRepositoryMock.findOrCreateByExtUserIdAndEmail.mockResolvedValue(
        faker.number.int(),
      );
      authRepositoryMock.signToken.mockReturnValue(
        faker.string.alphanumeric(64),
      );
    };

    const expectStamp = (mfaVerifiedAt: number | undefined): void => {
      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        expect.objectContaining({ mfa_verified_at: mfaVerifiedAt }),
        expect.anything(),
      );
    };

    it('should stamp mfa_verified_at when the provider performed MFA', async () => {
      const now = new Date();
      vi.setSystemTime(now);
      arrange(['pwd', 'mfa']);

      await target.authenticateWithOidc(
        faker.string.alphanumeric(32),
        codeVerifier,
      );

      expectStamp(Math.floor(now.getTime() / 1_000));
    });

    it('should stamp mfa_verified_at on a plain login, which is itself multi-factor', async () => {
      const now = new Date();
      vi.setSystemTime(now);
      arrange(['mfa']);

      await target.authenticateWithOidc(
        faker.string.alphanumeric(32),
        codeVerifier,
        false,
      );

      expectStamp(Math.floor(now.getTime() / 1_000));
    });

    it('should not stamp mfa_verified_at when amr is absent', async () => {
      // Auth0 omits `amr` when an existing SSO session is reused without a
      // challenge, which must not count as a fresh second factor.
      arrange(undefined);

      await target.authenticateWithOidc(
        faker.string.alphanumeric(32),
        codeVerifier,
      );

      expectStamp(undefined);
    });

    it('should not stamp mfa_verified_at when amr lacks mfa', async () => {
      arrange(['pwd']);

      await target.authenticateWithOidc(
        faker.string.alphanumeric(32),
        codeVerifier,
      );

      expectStamp(undefined);
    });

    it('should reject an elevation callback whose token does not prove MFA', async () => {
      // Guards against the tenant silently ignoring acr_values because the
      // post-login Action is missing or misconfigured.
      arrange(['pwd']);

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
          true,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    it('should reject an elevation callback whose token has no amr at all', async () => {
      arrange(undefined);

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
          true,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    it('should accept an elevation callback whose token proves MFA', async () => {
      const now = new Date();
      vi.setSystemTime(now);
      arrange(['mfa']);
      // A step-up needs a live session to elevate.
      authRepositoryMock.decodeToken.mockReturnValue({
        ...oidcAuthPayloadDtoBuilder().build(),
        exp: new Date(now.getTime() + 3_600 * 1_000),
        nbf: undefined,
        iat: undefined,
      });

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
          true,
          faker.string.alphanumeric(64),
        ),
      ).resolves.toEqual(
        expect.objectContaining({ accessToken: expect.any(String) }),
      );
    });
  });

  describe('session lifetime on step-up', () => {
    const arrange = (): void => {
      auth0RepositoryMock.authenticateWithAuthorizationCode.mockResolvedValue({
        sub: `auth0|${faker.string.uuid()}`,
        email: fakeEmailAddress(),
        email_verified: true,
        exp: undefined,
        nbf: undefined,
        iat: undefined,
        amr: ['mfa'],
      });
      usersRepositoryMock.findOrCreateByExtUserIdAndEmail.mockResolvedValue(
        faker.number.int(),
      );
      authRepositoryMock.signToken.mockReturnValue(
        faker.string.alphanumeric(64),
      );
    };

    // The session lifetime is an absolute timeout. A step-up proves only the
    // second factor, so it must not reset that clock.
    it('should keep the prior session expiry instead of extending the session', async () => {
      const now = new Date();
      vi.setSystemTime(now);
      arrange();
      // Strictly inside the max-validity window, so the carry-over branch —
      // not the bound — decides the expiry.
      const remainingSeconds = faker.number.int({
        min: 60,
        max: maxValidityPeriodInSeconds - 60,
      });
      const priorExp = new Date(now.getTime() + remainingSeconds * 1_000);
      const priorAccessToken = faker.string.alphanumeric(64);
      authRepositoryMock.decodeToken.mockReturnValue({
        ...oidcAuthPayloadDtoBuilder().build(),
        exp: priorExp,
        nbf: undefined,
        iat: undefined,
      });

      const result = await target.authenticateWithOidc(
        faker.string.alphanumeric(32),
        codeVerifier,
        true,
        priorAccessToken,
      );

      expect(authRepositoryMock.decodeToken).toHaveBeenCalledWith(
        priorAccessToken,
      );
      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ exp: priorExp }),
      );
      expect(result.maxAge).toBe(remainingSeconds);
    });

    // The max-validity bound applies to the carried-over expiry too: a prior
    // token claiming more than the constant allows never propagates.
    it('should not carry over a prior expiry beyond the max-validity bound', async () => {
      const now = new Date();
      vi.setSystemTime(now);
      arrange();
      const beyondMax = new Date(
        now.getTime() + (maxValidityPeriodInSeconds + 60) * 1_000,
      );
      authRepositoryMock.decodeToken.mockReturnValue({
        ...oidcAuthPayloadDtoBuilder().build(),
        exp: beyondMax,
        nbf: undefined,
        iat: undefined,
      });

      await target.authenticateWithOidc(
        faker.string.alphanumeric(32),
        codeVerifier,
        true,
        faker.string.alphanumeric(64),
      );

      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          exp: new Date(now.getTime() + maxValidityPeriodInSeconds * 1_000),
        }),
      );
    });

    // A step-up elevates an existing session; without one — e.g. it expired
    // while the user was on the challenge page — there is nothing to elevate,
    // and minting a fresh session would let elevation double as a login.
    it('should reject the step-up when the prior session cannot be decoded', async () => {
      const now = new Date();
      vi.setSystemTime(now);
      arrange();
      authRepositoryMock.decodeToken.mockImplementation(() => {
        throw new Error('jwt expired');
      });

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
          true,
          faker.string.alphanumeric(64),
        ),
      ).rejects.toThrow(UnauthorizedException);

      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    it('should reject the step-up when there is no prior session', async () => {
      const now = new Date();
      vi.setSystemTime(now);
      arrange();

      await expect(
        target.authenticateWithOidc(
          faker.string.alphanumeric(32),
          codeVerifier,
          true,
        ),
      ).rejects.toThrow(UnauthorizedException);

      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    it('should ignore the prior session on a plain login', async () => {
      const now = new Date();
      vi.setSystemTime(now);
      arrange();

      const result = await target.authenticateWithOidc(
        faker.string.alphanumeric(32),
        codeVerifier,
        false,
        faker.string.alphanumeric(64),
      );

      expect(authRepositoryMock.decodeToken).not.toHaveBeenCalled();
      expect(result.maxAge).toBe(maxValidityPeriodInSeconds);
    });
  });

  describe('verifyState', () => {
    it('should return the verified state', () => {
      const stateToken = faker.string.alphanumeric(64);
      const state = oidcStateBuilder()
        .with('elevate', faker.datatype.boolean())
        .build();
      authRepositoryMock.verifyOidcState.mockReturnValue(state);

      expect(target.verifyState(stateToken)).toBe(state);
      expect(authRepositoryMock.verifyOidcState).toHaveBeenCalledWith(
        stateToken,
      );
    });

    it('should return undefined without a state', () => {
      expect(target.verifyState(undefined)).toBeUndefined();
      expect(authRepositoryMock.verifyOidcState).not.toHaveBeenCalled();
    });

    it('should return undefined instead of throwing when the state does not verify', () => {
      authRepositoryMock.verifyOidcState.mockImplementation(() => {
        throw new Error('jwt expired');
      });

      expect(target.verifyState(faker.string.alphanumeric(64))).toBeUndefined();
    });
  });

  describe('createOidcAuthorizationRequest', () => {
    it('should return authorizationUrl, stateMaxAge and a signed state with a csrf token', () => {
      const now = faker.date.recent();
      vi.setSystemTime(now);
      const authorizationUrl = faker.internet.url();
      const signedState = faker.string.alphanumeric(64);
      auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(authorizationUrl);
      authRepositoryMock.signOidcState.mockReturnValue(signedState);

      const result = target.createOidcAuthorizationRequest();

      expect(result.authorizationUrl).toBe(authorizationUrl);
      expect(result.stateMaxAge).toBe(stateTtlMs);
      expect(result.state).toBe(signedState);
      expect(authRepositoryMock.signOidcState).toHaveBeenCalledWith(
        {
          csrf: expect.stringMatching(/^[0-9a-f]{64}$/),
          redirectUrl: undefined,
          enroll: undefined,
          elevate: undefined,
        },
        { iat: now, exp: new Date(now.getTime() + stateTtlMs) },
      );
      expect(auth0RepositoryMock.getAuthorizationUrl).toHaveBeenCalledWith(
        signedState,
        getS256CodeChallenge(result.codeVerifier),
        { connection: undefined, enroll: undefined, elevate: undefined },
      );
    });

    it('should sign the enroll and elevate flags into the state', () => {
      auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(
        faker.internet.url(),
      );

      target.createOidcAuthorizationRequest(undefined, {
        enroll: true,
        elevate: true,
      });

      expect(authRepositoryMock.signOidcState).toHaveBeenCalledWith(
        expect.objectContaining({ enroll: true, elevate: true }),
        expect.anything(),
      );
    });

    it('should generate a 43-character base64url PKCE code verifier', () => {
      auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(
        faker.internet.url(),
      );

      const result = target.createOidcAuthorizationRequest();

      expect(result.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it('should generate a new PKCE code verifier on each call', () => {
      auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(
        faker.internet.url(),
      );

      const first = target.createOidcAuthorizationRequest();
      const second = target.createOidcAuthorizationRequest();

      expect(first.codeVerifier).not.toBe(second.codeVerifier);
    });

    it('should not put the PKCE code verifier in the state', () => {
      auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(
        faker.internet.url(),
      );

      const result = target.createOidcAuthorizationRequest();

      expect(authRepositoryMock.signOidcState).toHaveBeenCalledWith(
        {
          csrf: expect.not.stringContaining(result.codeVerifier),
          redirectUrl: undefined,
          enroll: undefined,
          elevate: undefined,
        },
        expect.anything(),
      );
    });

    it('should pass connection through to the repository', () => {
      const authorizationUrl = faker.internet.url();
      auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(authorizationUrl);

      const signedState = faker.string.alphanumeric(64);
      authRepositoryMock.signOidcState.mockReturnValue(signedState);

      const result = target.createOidcAuthorizationRequest(undefined, {
        connection: 'google-oauth2',
      });

      expect(result.authorizationUrl).toBe(authorizationUrl);
      expect(auth0RepositoryMock.getAuthorizationUrl).toHaveBeenCalledWith(
        signedState,
        getS256CodeChallenge(result.codeVerifier),
        { connection: 'google-oauth2', enroll: undefined, elevate: undefined },
      );
    });

    it('should encode redirectUrl in the state', () => {
      const authorizationUrl = faker.internet.url();
      auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(authorizationUrl);

      const redirectUrl = new URL('/settings', postLoginRedirectUri).toString();
      target.createOidcAuthorizationRequest(redirectUrl);

      expect(authRepositoryMock.signOidcState).toHaveBeenCalledWith(
        expect.objectContaining({ redirectUrl }),
        expect.anything(),
      );
    });

    it('should resolve a relative path to an absolute URL', () => {
      const authorizationUrl = faker.internet.url();
      auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(authorizationUrl);

      const path = `/${faker.word.noun()}`;
      target.createOidcAuthorizationRequest(path);

      const expectedUrl = new URL(path, postLoginRedirectUri).toString();
      expect(authRepositoryMock.signOidcState).toHaveBeenCalledWith(
        expect.objectContaining({ redirectUrl: expectedUrl }),
        expect.anything(),
      );
    });

    it('should throw a 400 for cross-origin redirectUrl', () => {
      expect(() =>
        target.createOidcAuthorizationRequest('https://evil.com/phish'),
      ).toThrow(HttpExceptionNoLog);
    });

    it('should throw a 400 when the resolved redirectUrl is too long for the state', () => {
      const path = `/${faker.string.alpha(2047)}`;

      expect(() => target.createOidcAuthorizationRequest(path)).toThrow(
        new HttpExceptionNoLog(
          'redirect_url exceeds max length',
          HttpStatus.BAD_REQUEST,
          'Bad Request',
        ),
      );
      expect(authRepositoryMock.signOidcState).not.toHaveBeenCalled();
    });

    describe('with allowedRedirectDomain, test env', () => {
      let domainTarget: OidcAuthService;
      const allowedDomain = '5afe.dev';

      beforeEach(() => {
        const fakeConfigurationService = new FakeConfigurationService();
        fakeConfigurationService.set(
          'auth.maxValidityPeriodSeconds',
          maxValidityPeriodInSeconds,
        );
        fakeConfigurationService.set('auth.stateTtlMs', stateTtlMs);
        fakeConfigurationService.set(
          'auth.postLoginRedirectUri',
          `https://safe-wallet-web.dev.${allowedDomain}/welcome`,
        );
        fakeConfigurationService.set(
          'auth.allowedRedirectDomain',
          allowedDomain,
        );
        fakeConfigurationService.set('application.isProduction', false);

        domainTarget = new OidcAuthService(
          authRepositoryMock,
          fakeConfigurationService,
          usersRepositoryMock,
          auth0RepositoryMock,
          loggingServiceMock,
        );
      });

      it('should accept a subdomain of the allowed domain', () => {
        auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(
          faker.internet.url(),
        );

        const redirectUrl = `https://feat_branch--walletweb.review.${allowedDomain}/welcome/spaces`;
        domainTarget.createOidcAuthorizationRequest(redirectUrl);

        expect(authRepositoryMock.signOidcState).toHaveBeenCalledWith(
          expect.objectContaining({ redirectUrl }),
          expect.anything(),
        );
      });

      it('should accept the exact allowed domain', () => {
        auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(
          faker.internet.url(),
        );

        const redirectUrl = `https://${allowedDomain}/settings`;
        domainTarget.createOidcAuthorizationRequest(redirectUrl);

        expect(authRepositoryMock.signOidcState).toHaveBeenCalledWith(
          expect.objectContaining({ redirectUrl }),
          expect.anything(),
        );
      });

      it('should reject a different domain', () => {
        expect(() =>
          domainTarget.createOidcAuthorizationRequest('https://evil.com/phish'),
        ).toThrow(HttpExceptionNoLog);
      });

      it('should reject a domain that only contains the suffix as a substring', () => {
        expect(() =>
          domainTarget.createOidcAuthorizationRequest(
            `https://evil-${allowedDomain}/phish`,
          ),
        ).toThrow(HttpExceptionNoLog);
      });

      it('should accept a deeply nested subdomain', () => {
        auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(
          faker.internet.url(),
        );

        const redirectUrl = `https://a.b.c.${allowedDomain}/welcome`;
        domainTarget.createOidcAuthorizationRequest(redirectUrl);

        expect(authRepositoryMock.signOidcState).toHaveBeenCalledWith(
          expect.objectContaining({ redirectUrl }),
          expect.anything(),
        );
      });

      it('should resolve a relative path against postLoginRedirectUri', () => {
        auth0RepositoryMock.getAuthorizationUrl.mockReturnValue(
          faker.internet.url(),
        );

        const path = `/${faker.word.noun()}`;
        domainTarget.createOidcAuthorizationRequest(path);

        expect(authRepositoryMock.signOidcState).toHaveBeenCalledWith(
          expect.objectContaining({
            redirectUrl: `https://safe-wallet-web.dev.${allowedDomain}${path}`,
          }),
          expect.anything(),
        );
      });

      it('should reject a non-HTTPS URL', () => {
        expect(() =>
          domainTarget.createOidcAuthorizationRequest(
            `http://${allowedDomain}/settings`,
          ),
        ).toThrow(HttpExceptionNoLog);
      });

      it('should reject a URL with userinfo even if hostname matches', () => {
        expect(() =>
          domainTarget.createOidcAuthorizationRequest(
            `https://attacker.com@${allowedDomain}/phish`,
          ),
        ).toThrow(HttpExceptionNoLog);
      });

      it('should reject a URL with a port', () => {
        expect(() =>
          domainTarget.createOidcAuthorizationRequest(
            `https://${allowedDomain}:8080/settings`,
          ),
        ).toThrow(HttpExceptionNoLog);
      });
    });

    describe('with allowedRedirectDomain, production env', () => {
      it('should ignore allowedRedirectDomain and fall back to exact-origin check', () => {
        const fakeConfigurationService = new FakeConfigurationService();
        fakeConfigurationService.set(
          'auth.maxValidityPeriodSeconds',
          maxValidityPeriodInSeconds,
        );
        fakeConfigurationService.set('auth.stateTtlMs', stateTtlMs);
        fakeConfigurationService.set(
          'auth.postLoginRedirectUri',
          `https://app.5afe.dev/welcome`,
        );
        fakeConfigurationService.set('auth.allowedRedirectDomain', '5afe.dev');
        fakeConfigurationService.set('application.isProduction', true);

        const prodTarget = new OidcAuthService(
          authRepositoryMock,
          fakeConfigurationService,
          usersRepositoryMock,
          auth0RepositoryMock,
          loggingServiceMock,
        );

        // A subdomain that would pass the domain-suffix check should be
        // rejected because production uses exact-origin matching instead.
        expect(() =>
          prodTarget.createOidcAuthorizationRequest(
            'https://preview.5afe.dev/settings',
          ),
        ).toThrow(HttpExceptionNoLog);
      });
    });
  });

  describe('getPostLoginRedirectUri', () => {
    it('should return the configured redirect URI when called without state', () => {
      expect(target.getPostLoginRedirectUri()).toBe(postLoginRedirectUri);
    });

    it('should return the configured redirect URI when state has no redirectUrl', () => {
      const state = oidcStateBuilder().build();

      expect(target.getPostLoginRedirectUri(state)).toBe(postLoginRedirectUri);
    });

    it('should return redirectUrl from state when present and same-origin', () => {
      const redirectUrl = new URL(
        `/${faker.word.noun()}`,
        postLoginRedirectUri,
      ).toString();
      const state = oidcStateBuilder().with('redirectUrl', redirectUrl).build();

      expect(target.getPostLoginRedirectUri(state)).toBe(redirectUrl);
    });

    it('should fall back to the configured redirect URI when redirectUrl is no longer allowed', () => {
      const state = oidcStateBuilder()
        .with('redirectUrl', `https://${faker.internet.domainName()}/`)
        .build();

      expect(target.getPostLoginRedirectUri(state)).toBe(postLoginRedirectUri);
      expect(loggingServiceMock.warn).toHaveBeenCalledWith(
        expect.stringContaining('redirect URL in state rejected'),
      );
    });
  });

  describe('MFA switch', () => {
    const authPayload = new AuthPayload({
      auth_method: AuthMethod.Oidc,
      sub: faker.number.int().toString(),
    });
    const extUserId = `auth0|${faker.string.uuid()}`;
    const totpMethod = { id: `totp|${faker.string.uuid()}`, type: 'totp' };
    const recoveryMethod = {
      id: `recovery-code|${faker.string.uuid()}`,
      type: 'recovery-code',
    };

    beforeEach(() => {
      usersRepositoryMock.findOneOrFail.mockResolvedValue({
        extUserId,
      } as Awaited<ReturnType<IUsersRepository['findOneOrFail']>>);
    });

    describe('listAuthenticators', () => {
      it('should map the Auth0 authentication methods', async () => {
        auth0RepositoryMock.listUserAuthenticationMethods.mockResolvedValue([
          totpMethod,
          recoveryMethod,
        ]);

        await expect(target.listAuthenticators(authPayload)).resolves.toEqual([
          expect.objectContaining({ id: totpMethod.id, type: 'totp' }),
          expect.objectContaining({
            id: recoveryMethod.id,
            type: 'recovery-code',
          }),
        ]);
      });

      it('should reject users without a linked OIDC identity', async () => {
        usersRepositoryMock.findOneOrFail.mockResolvedValue({
          extUserId: null,
        } as Awaited<ReturnType<IUsersRepository['findOneOrFail']>>);

        await expect(target.listAuthenticators(authPayload)).rejects.toThrow(
          new UnauthorizedException('User is not linked to an OIDC identity'),
        );
      });
    });

    describe('cleanupSupersededAuthenticators', () => {
      it('should delete all TOTP enrollments except the newest', async () => {
        const oldMethod = {
          id: 'totp|old',
          type: 'totp',
          created_at: '2026-07-01T10:00:00.000Z',
        };
        const newMethod = {
          id: 'totp|new',
          type: 'totp',
          created_at: '2026-07-17T10:00:00.000Z',
        };
        auth0RepositoryMock.listUserAuthenticationMethods.mockResolvedValue([
          newMethod,
          oldMethod,
          recoveryMethod,
        ]);

        await target.cleanupSupersededAuthenticators(
          Number(authPayload.getUserId()),
        );

        expect(
          auth0RepositoryMock.deleteUserAuthenticationMethod,
        ).toHaveBeenCalledTimes(1);
        expect(
          auth0RepositoryMock.deleteUserAuthenticationMethod,
        ).toHaveBeenCalledWith(extUserId, oldMethod.id);
      });

      it('should not delete anything when a single TOTP enrollment exists', async () => {
        auth0RepositoryMock.listUserAuthenticationMethods.mockResolvedValue([
          totpMethod,
          recoveryMethod,
        ]);

        await target.cleanupSupersededAuthenticators(
          Number(authPayload.getUserId()),
        );

        expect(
          auth0RepositoryMock.deleteUserAuthenticationMethod,
        ).not.toHaveBeenCalled();
      });

      it('should abort cleanup when a TOTP created_at is missing', async () => {
        auth0RepositoryMock.listUserAuthenticationMethods.mockResolvedValue([
          {
            id: 'totp|dated',
            type: 'totp',
            created_at: '2026-07-01T10:00:00.000Z',
          },
          {
            id: 'totp|missing-created-at',
            type: 'totp',
          },
          recoveryMethod,
        ]);

        await expect(
          target.cleanupSupersededAuthenticators(
            Number(authPayload.getUserId()),
          ),
        ).rejects.toThrow(
          'Cannot clean up TOTP authentication methods without created_at',
        );
        expect(
          auth0RepositoryMock.deleteUserAuthenticationMethod,
        ).not.toHaveBeenCalled();
      });
    });
  });
});
