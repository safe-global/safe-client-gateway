// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
} from '@nestjs/common';
import type { Hex } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import type { JwtPayloadWithClaims } from '#/datasources/jwt/jwt-claims.entity';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { ILoggingService } from '#/logging/logging.interface';
import type { IAuthRepository } from '#/modules/auth/domain/auth.repository.interface';
import {
  oidcAuthPayloadDtoBuilder,
  siweAuthPayloadDtoBuilder,
} from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import {
  AuthMethod,
  AuthPayload,
  type AuthPayloadDto,
} from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthService } from '#/modules/auth/routes/auth.service';
import { MIN_TOKEN_LIFETIME_SECONDS } from '#/modules/auth/utils/token-expiration.utils';
import { siweMessageBuilder } from '#/modules/siwe/domain/entities/__tests__/siwe-message.builder';
import type { ISiweRepository } from '#/modules/siwe/domain/siwe.repository.interface';
import type { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import { fakeEmailAddress } from '#/validation/entities/schemas/__tests__/email-address.builder';

const siweRepositoryMock = {
  generateNonce: vi.fn(),
  getValidatedSiweMessage: vi.fn(),
} as MockedObject<ISiweRepository>;

const authRepositoryMock = {
  signToken: vi.fn(),
  verifyToken: vi.fn(),
  decodeToken: vi.fn(),
  decodeTokenWithoutVerification: vi.fn(),
} as MockedObject<IAuthRepository>;

const usersRepositoryMock = {
  findOrCreateByWalletAddress: vi.fn(),
  findEmailById: vi.fn(),
} as MockedObject<IUsersRepository>;

const loggingServiceMock = {
  debug: vi.fn(),
} as MockedObject<ILoggingService>;

describe('AuthService', () => {
  let target: AuthService;
  let maxValidityPeriodInSeconds: number;
  let postLoginRedirectUri: string;
  let auth0Domain: string;
  let auth0ClientId: string;

  function createService(
    overrides?: Partial<{
      auth0Domain: string;
      auth0ClientId: string;
      postLoginRedirectUri: string;
    }>,
  ): AuthService {
    const fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set(
      'auth.maxValidityPeriodSeconds',
      maxValidityPeriodInSeconds,
    );
    fakeConfigurationService.set(
      'auth.postLoginRedirectUri',
      overrides?.postLoginRedirectUri ?? postLoginRedirectUri,
    );
    fakeConfigurationService.set('application.isProduction', true);
    if (overrides?.auth0Domain) {
      fakeConfigurationService.set('auth.auth0.domain', overrides.auth0Domain);
    }
    if (overrides?.auth0ClientId) {
      fakeConfigurationService.set(
        'auth.auth0.clientId',
        overrides.auth0ClientId,
      );
    }
    return new AuthService(
      siweRepositoryMock,
      authRepositoryMock,
      fakeConfigurationService,
      usersRepositoryMock,
      loggingServiceMock,
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();

    maxValidityPeriodInSeconds = faker.number.int({ min: 3600, max: 86400 });
    postLoginRedirectUri = faker.internet.url({ appendSlash: false });
    auth0Domain = faker.internet.domainName();
    auth0ClientId = faker.string.uuid();

    target = createService({
      auth0Domain,
      auth0ClientId,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('getNonce', () => {
    it('should return a generated nonce', async () => {
      const nonce = { nonce: faker.string.alphanumeric(32) };
      siweRepositoryMock.generateNonce.mockResolvedValue(nonce);

      const result = await target.getNonce();

      expect(result).toEqual(nonce);
      expect(siweRepositoryMock.generateNonce).toHaveBeenCalledTimes(1);
    });
  });

  describe('authenticateWithSiwe', () => {
    let siweArgs: {
      message: string;
      signature: Hex;
    };
    let now: Date;
    let userId: number;

    beforeEach(() => {
      now = new Date();
      vi.setSystemTime(now);

      siweArgs = {
        message: faker.lorem.sentence(),
        signature: `0x${faker.string.hexadecimal({ length: 130 }).slice(2)}`,
      };
      userId = faker.number.int({ min: 1, max: 1000 });

      usersRepositoryMock.findOrCreateByWalletAddress.mockResolvedValue(userId);
    });

    it('should sign a token with validated SIWE message fields', async () => {
      const expectedToken = faker.string.alphanumeric(32);
      const siweMessage = siweMessageBuilder()
        .with(
          'expirationTime',
          new Date(now.getTime() + 30 * 60 * 1_000), // 30 min from now
        )
        .with('issuedAt', now)
        .with('notBefore', now)
        .build();

      siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(siweMessage);
      authRepositoryMock.signToken.mockReturnValue(expectedToken);

      const result = await target.authenticateWithSiwe(siweArgs);

      expect(result).toEqual({ accessToken: expectedToken });
      expect(siweRepositoryMock.getValidatedSiweMessage).toHaveBeenCalledWith(
        siweArgs,
      );
      expect(
        usersRepositoryMock.findOrCreateByWalletAddress,
      ).toHaveBeenCalledWith(siweMessage.address);
      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        {
          auth_method: 'siwe',
          sub: userId.toString(),
          chain_id: siweMessage.chainId.toString(),
          signer_address: siweMessage.address,
        },
        {
          nbf: new Date(siweMessage.notBefore!),
          exp: new Date(siweMessage.expirationTime!),
          iat: new Date(siweMessage.issuedAt!),
        },
      );
    });

    it('should use max expiration time when expirationTime is not set', async () => {
      const siweMessage = siweMessageBuilder()
        .with('expirationTime', undefined)
        .with('issuedAt', now)
        .with('notBefore', undefined)
        .build();

      siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(siweMessage);
      authRepositoryMock.signToken.mockReturnValue('token');

      await target.authenticateWithSiwe(siweArgs);

      const maxExpiration = new Date(
        now.getTime() + maxValidityPeriodInSeconds * 1_000,
      );
      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          exp: maxExpiration,
        }),
      );
    });

    it('should omit nbf when notBefore is not set', async () => {
      const siweMessage = siweMessageBuilder()
        .with('notBefore', undefined)
        .with('expirationTime', new Date(now.getTime() + 30 * 60 * 1_000))
        .with('issuedAt', now)
        .build();

      siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(siweMessage);
      authRepositoryMock.signToken.mockReturnValue('token');

      await target.authenticateWithSiwe(siweArgs);

      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        expect.anything(),
        expect.not.objectContaining({ nbf: expect.anything() }),
      );
    });

    it('should use current date for iat when issuedAt is not set', async () => {
      const siweMessage = siweMessageBuilder()
        .with('issuedAt', undefined)
        .with('expirationTime', new Date(now.getTime() + 30 * 60 * 1_000))
        .with('notBefore', undefined)
        .build();

      siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(siweMessage);
      authRepositoryMock.signToken.mockReturnValue('token');

      await target.authenticateWithSiwe(siweArgs);

      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          iat: now,
        }),
      );
    });

    it('should throw ForbiddenException when expirationTime exceeds max validity', async () => {
      const tooFarExpiration = new Date(
        now.getTime() + (maxValidityPeriodInSeconds + 1) * 1_000,
      );

      const siweMessage = siweMessageBuilder()
        .with('expirationTime', tooFarExpiration)
        .build();

      siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(siweMessage);

      await expect(target.authenticateWithSiwe(siweArgs)).rejects.toThrow(
        new ForbiddenException(
          `Cannot issue token for longer than ${maxValidityPeriodInSeconds} seconds`,
        ),
      );

      expect(
        usersRepositoryMock.findOrCreateByWalletAddress,
      ).not.toHaveBeenCalled();
      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    it('should reject with an unlogged 401 when expirationTime has passed', async () => {
      const siweMessage = siweMessageBuilder()
        .with(
          'expirationTime',
          new Date(
            now.getTime() - faker.number.int({ min: 1_000, max: 30_000 }),
          ),
        )
        .build();

      siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(siweMessage);

      await expect(target.authenticateWithSiwe(siweArgs)).rejects.toStrictEqual(
        new HttpExceptionNoLog(
          'Invalid message',
          HttpStatus.UNAUTHORIZED,
          'Unauthorized',
        ),
      );

      expect(
        usersRepositoryMock.findOrCreateByWalletAddress,
      ).not.toHaveBeenCalled();
      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    describe('minimum token lifetime', () => {
      // A sub-second clock means the floored exp falls short of the minimum by a fraction
      const setSubSecondNow = (): void => {
        const startOfSecond = Math.floor(now.getTime() / 1_000) * 1_000;
        now = new Date(startOfSecond + faker.number.int({ min: 1, max: 999 }));
        vi.setSystemTime(now);
      };
      const getEarliestAcceptedExpiry = (): number => {
        const minimumInMs = MIN_TOKEN_LIFETIME_SECONDS * 1_000;
        return Math.ceil((now.getTime() + minimumInMs) / 1_000) * 1_000;
      };

      it('should reject with an unlogged 401 when expirationTime leaves less than the minimum', async () => {
        setSubSecondNow();
        const siweMessage = siweMessageBuilder()
          .with('expirationTime', new Date(getEarliestAcceptedExpiry() - 1))
          .build();

        siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(
          siweMessage,
        );

        await expect(
          target.authenticateWithSiwe(siweArgs),
        ).rejects.toStrictEqual(
          new HttpExceptionNoLog(
            'Invalid message',
            HttpStatus.UNAUTHORIZED,
            'Unauthorized',
          ),
        );

        expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
      });

      it('should sign a token when expirationTime leaves the minimum', async () => {
        setSubSecondNow();
        const expirationTime = new Date(getEarliestAcceptedExpiry());
        const siweMessage = siweMessageBuilder()
          .with('expirationTime', expirationTime)
          .build();
        const expectedToken = faker.string.alphanumeric(32);

        siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(
          siweMessage,
        );
        authRepositoryMock.signToken.mockReturnValue(expectedToken);

        await expect(target.authenticateWithSiwe(siweArgs)).resolves.toEqual({
          accessToken: expectedToken,
        });
        expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ exp: expirationTime }),
        );
      });

      it('should reject with an unlogged 401 when the wallet lookup uses up the minimum', async () => {
        const siweMessage = siweMessageBuilder()
          .with('expirationTime', new Date(getEarliestAcceptedExpiry()))
          .build();
        // The earliest accepted expiry leaves less than a second of slack
        const lookupDurationInMs = faker.number.int({ min: 1_000, max: 5_000 });

        siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(
          siweMessage,
        );
        usersRepositoryMock.findOrCreateByWalletAddress.mockImplementation(
          () => {
            vi.setSystemTime(now.getTime() + lookupDurationInMs);
            return Promise.resolve(userId);
          },
        );

        await expect(
          target.authenticateWithSiwe(siweArgs),
        ).rejects.toStrictEqual(
          new HttpExceptionNoLog(
            'Invalid message',
            HttpStatus.UNAUTHORIZED,
            'Unauthorized',
          ),
        );

        expect(
          usersRepositoryMock.findOrCreateByWalletAddress,
        ).toHaveBeenCalledWith(siweMessage.address);
        expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
      });
    });

    it('should keep notBefore as nbf when it is in the past', async () => {
      const notBefore = new Date(
        now.getTime() - faker.number.int({ min: 1_000, max: 30_000 }),
      );
      const siweMessage = siweMessageBuilder()
        .with('notBefore', notBefore)
        .with('expirationTime', new Date(now.getTime() + 30 * 60 * 1_000))
        .build();

      siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(siweMessage);
      authRepositoryMock.signToken.mockReturnValue(
        faker.string.alphanumeric(32),
      );

      await target.authenticateWithSiwe(siweArgs);

      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ nbf: notBefore }),
      );
    });

    it('should use the current date for nbf when notBefore is in the future', async () => {
      const siweMessage = siweMessageBuilder()
        .with(
          'notBefore',
          new Date(
            now.getTime() + faker.number.int({ min: 1_000, max: 30_000 }),
          ),
        )
        .with('expirationTime', new Date(now.getTime() + 30 * 60 * 1_000))
        .with('issuedAt', now)
        .build();

      siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(siweMessage);
      authRepositoryMock.signToken.mockReturnValue(
        faker.string.alphanumeric(32),
      );

      await target.authenticateWithSiwe(siweArgs);

      expect(authRepositoryMock.signToken).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          nbf: now,
        }),
      );
    });

    it.each([
      ['equals', (): number => 0],
      ['is before', (): number => faker.number.int({ min: 1, max: 5_000 })],
    ])(
      'should reject with an unlogged 401 when expirationTime %s notBefore',
      async (_, getOffsetInMs) => {
        const notBefore = new Date(
          now.getTime() + faker.number.int({ min: 10_000, max: 30_000 }),
        );
        // Far enough ahead to pass the minimum lifetime on its own
        const expirationTime = new Date(notBefore.getTime() - getOffsetInMs());
        const siweMessage = siweMessageBuilder()
          .with('notBefore', notBefore)
          .with('expirationTime', expirationTime)
          .build();

        siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(
          siweMessage,
        );

        await expect(
          target.authenticateWithSiwe(siweArgs),
        ).rejects.toStrictEqual(
          new HttpExceptionNoLog(
            'Invalid message',
            HttpStatus.UNAUTHORIZED,
            'Unauthorized',
          ),
        );

        expect(
          usersRepositoryMock.findOrCreateByWalletAddress,
        ).not.toHaveBeenCalled();
        expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
      },
    );

    it('should propagate errors from findOrCreateByWalletAddress', async () => {
      const siweMessage = siweMessageBuilder()
        .with('expirationTime', new Date(now.getTime() + 30 * 60 * 1_000))
        .with('issuedAt', now)
        .build();

      siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(siweMessage);
      const error = new Error('Database connection failed');
      usersRepositoryMock.findOrCreateByWalletAddress.mockRejectedValue(error);

      await expect(target.authenticateWithSiwe(siweArgs)).rejects.toThrow(
        error,
      );

      expect(authRepositoryMock.signToken).not.toHaveBeenCalled();
    });

    it('should not throw when expirationTime equals max validity', async () => {
      const exactMaxExpiration = new Date(
        now.getTime() + maxValidityPeriodInSeconds * 1_000,
      );

      const siweMessage = siweMessageBuilder()
        .with('expirationTime', exactMaxExpiration)
        .with('issuedAt', now)
        .build();

      siweRepositoryMock.getValidatedSiweMessage.mockResolvedValue(siweMessage);
      authRepositoryMock.signToken.mockReturnValue('token');

      await expect(target.authenticateWithSiwe(siweArgs)).resolves.toEqual({
        accessToken: 'token',
      });
    });
  });

  describe('getUserSession', () => {
    it('should reject with ForbiddenException when the user is not authenticated', async () => {
      const authPayload = new AuthPayload();

      await expect(target.getUserSession(authPayload)).rejects.toThrow(
        ForbiddenException,
      );
      expect(usersRepositoryMock.findEmailById).not.toHaveBeenCalled();
    });

    it('should return signerAddress for SIWE sessions without querying email', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());

      await expect(target.getUserSession(authPayload)).resolves.toEqual({
        id: authPayload.sub,
        authMethod: AuthMethod.Siwe,
        signerAddress: authPayload.signer_address,
      });
      expect(usersRepositoryMock.findEmailById).not.toHaveBeenCalled();
    });

    it('should return email for OIDC sessions when email is stored', async () => {
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      const email = fakeEmailAddress();
      usersRepositoryMock.findEmailById.mockResolvedValue(email);

      await expect(target.getUserSession(authPayload)).resolves.toEqual({
        id: authPayload.sub,
        authMethod: AuthMethod.Oidc,
        email,
      });
      expect(usersRepositoryMock.findEmailById).toHaveBeenCalledWith(
        Number(authPayload.sub),
      );
    });

    it('should omit email for OIDC sessions when no email is stored', async () => {
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      usersRepositoryMock.findEmailById.mockResolvedValue(undefined);

      await expect(target.getUserSession(authPayload)).resolves.toEqual({
        id: authPayload.sub,
        authMethod: AuthMethod.Oidc,
      });
      expect(usersRepositoryMock.findEmailById).toHaveBeenCalledWith(
        Number(authPayload.sub),
      );
    });
  });

  describe('getLogoutRedirectUrl', () => {
    it('should return Auth0 logout URL for OIDC token when Auth0 is configured', () => {
      authRepositoryMock.decodeTokenWithoutVerification.mockReturnValue({
        auth_method: 'oidc',
      } as unknown as JwtPayloadWithClaims<AuthPayloadDto>);

      const result = target.getLogoutRedirectUrl('some-access-token');

      expect(result).toBe(
        `https://${auth0Domain}/v2/logout?client_id=${auth0ClientId}&returnTo=${encodeURIComponent(postLoginRedirectUri)}`,
      );
    });

    it('should include redirect_url in Auth0 returnTo for OIDC token', () => {
      authRepositoryMock.decodeTokenWithoutVerification.mockReturnValue({
        auth_method: 'oidc',
      } as unknown as JwtPayloadWithClaims<AuthPayloadDto>);

      const redirectUrl = `${postLoginRedirectUri}/settings`;
      const result = target.getLogoutRedirectUrl(
        'some-access-token',
        redirectUrl,
      );

      expect(result).toBe(
        `https://${auth0Domain}/v2/logout?client_id=${auth0ClientId}&returnTo=${encodeURIComponent(redirectUrl)}`,
      );
    });

    it('should return direct redirect URL for SiWe token', () => {
      authRepositoryMock.decodeTokenWithoutVerification.mockReturnValue({
        auth_method: 'siwe',
      } as unknown as JwtPayloadWithClaims<AuthPayloadDto>);

      const result = target.getLogoutRedirectUrl('some-access-token');

      expect(result).toBe(postLoginRedirectUri);
    });

    it('should return direct redirect URL when no access token', () => {
      const result = target.getLogoutRedirectUrl(undefined);

      expect(result).toBe(postLoginRedirectUri);
      expect(
        authRepositoryMock.decodeTokenWithoutVerification,
      ).not.toHaveBeenCalled();
    });

    it('should return direct redirect URL when token is corrupt', () => {
      authRepositoryMock.decodeTokenWithoutVerification.mockImplementation(
        () => {
          throw new Error('Invalid token');
        },
      );

      const result = target.getLogoutRedirectUrl('corrupt-token');

      expect(result).toBe(postLoginRedirectUri);
    });

    it('should return direct redirect URL when token decode returns null', () => {
      authRepositoryMock.decodeTokenWithoutVerification.mockReturnValue(null);

      const result = target.getLogoutRedirectUrl('malformed-token');

      expect(result).toBe(postLoginRedirectUri);
    });

    it('should return direct redirect URL for OIDC token when Auth0 is not configured', () => {
      const serviceWithoutAuth0 = createService();
      authRepositoryMock.decodeTokenWithoutVerification.mockReturnValue({
        auth_method: 'oidc',
      } as unknown as JwtPayloadWithClaims<AuthPayloadDto>);

      const result =
        serviceWithoutAuth0.getLogoutRedirectUrl('some-access-token');

      expect(result).toBe(postLoginRedirectUri);
    });

    it('should throw BadRequestException for a redirect_url with credentials on the post-login origin', () => {
      authRepositoryMock.decodeTokenWithoutVerification.mockReturnValue(
        oidcAuthPayloadDtoBuilder().build() as JwtPayloadWithClaims<AuthPayloadDto>,
      );
      const { protocol, host } = new URL(postLoginRedirectUri);
      const redirectUrl = `${protocol}//${faker.internet.username()}:${faker.internet.password()}@${host}/${faker.word.noun()}`;

      expect(() =>
        target.getLogoutRedirectUrl(faker.string.alphanumeric(), redirectUrl),
      ).toThrow(BadRequestException);
    });

    it('should throw BadRequestException for cross-origin redirect_url', () => {
      expect(() =>
        target.getLogoutRedirectUrl(undefined, 'https://evil.com'),
      ).toThrow(BadRequestException);
    });
  });
});
