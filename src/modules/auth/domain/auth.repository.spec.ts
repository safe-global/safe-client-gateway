// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { sign } from 'jsonwebtoken';
import { ZodError } from 'zod';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { JWT_HS_ALGORITHM } from '#/datasources/jwt/jwt.constants';
import { jwtClientFactory } from '#/datasources/jwt/jwt.module';
import { JwtService } from '#/datasources/jwt/jwt.service';
import { toSecondsTimestamp } from '#/domain/common/utils/time';
import { AuthRepository } from '#/modules/auth/domain/auth.repository';
import { oidcAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { oidcStateBuilder } from '#/modules/auth/domain/entities/__tests__/oidc-state.builder';
import { OIDC_STATE_AUDIENCE } from '#/modules/auth/domain/entities/oidc-state.entity';

describe('AuthRepository', () => {
  let target: AuthRepository;
  let jwtService: JwtService;
  let issuer: string;
  let secret: string;

  function getStateLifetimeInSeconds(): number {
    return faker.number.int({ min: 60, max: 300 });
  }

  function getStateTokenOptions(): { iat: Date; exp: Date } {
    const iat = new Date();
    return {
      iat,
      exp: new Date(iat.getTime() + getStateLifetimeInSeconds() * 1_000),
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    issuer = faker.word.noun();
    secret = faker.string.alphanumeric(32);

    const fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set('jwt.issuer', issuer);
    fakeConfigurationService.set('jwt.secret', secret);

    jwtService = new JwtService(jwtClientFactory(), fakeConfigurationService);
    target = new AuthRepository(jwtService);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('OIDC state', () => {
    it('should verify a state it signed', () => {
      const state = oidcStateBuilder()
        .with('redirectUrl', faker.internet.url())
        .with('enroll', faker.datatype.boolean())
        .with('elevate', faker.datatype.boolean())
        .build();

      const stateToken = target.signOidcState(state, getStateTokenOptions());

      expect(target.verifyOidcState(stateToken)).toMatchObject(state);
    });

    it('should reject an expired state', () => {
      const options = getStateTokenOptions();
      const stateToken = target.signOidcState(
        oidcStateBuilder().build(),
        options,
      );

      vi.setSystemTime(options.exp);

      expect(() => target.verifyOidcState(stateToken)).toThrow('jwt expired');
    });

    it('should reject a state whose payload was changed', () => {
      const stateToken = target.signOidcState(
        oidcStateBuilder().build(),
        getStateTokenOptions(),
      );
      const [header, , signature] = stateToken.split('.');
      const forgedPayload = Buffer.from(
        JSON.stringify({
          ...oidcStateBuilder().build(),
          redirectUrl: faker.internet.url(),
          aud: OIDC_STATE_AUDIENCE,
          iss: issuer,
          exp: toSecondsTimestamp(new Date()) + getStateLifetimeInSeconds(),
        }),
      ).toString('base64url');

      expect(() =>
        target.verifyOidcState(`${header}.${forgedPayload}.${signature}`),
      ).toThrow('invalid signature');
    });

    it('should reject a state signed with another secret', () => {
      const stateToken = sign(
        {
          ...oidcStateBuilder().build(),
          aud: OIDC_STATE_AUDIENCE,
          iss: issuer,
        },
        faker.string.alphanumeric(32),
        { algorithm: JWT_HS_ALGORITHM, expiresIn: getStateLifetimeInSeconds() },
      );

      expect(() => target.verifyOidcState(stateToken)).toThrow(
        'invalid signature',
      );
    });

    it('should reject a state without an expiry', () => {
      const stateToken = jwtService.sign({
        ...oidcStateBuilder().build(),
        aud: OIDC_STATE_AUDIENCE,
      });

      expect(() => target.verifyOidcState(stateToken)).toThrow(ZodError);
    });

    it('should reject a session token as a state', () => {
      const accessToken = target.signToken(oidcAuthPayloadDtoBuilder().build());

      expect(() => target.verifyOidcState(accessToken)).toThrow(
        'jwt audience invalid',
      );
    });

    it('should reject a state as a session token', () => {
      const stateToken = target.signOidcState(
        oidcStateBuilder().build(),
        getStateTokenOptions(),
      );

      expect(() => target.verifyToken(stateToken)).toThrow(
        'jwt audience invalid',
      );
    });

    it('should reject a malformed state', () => {
      const malformedState = Buffer.from(
        JSON.stringify(oidcStateBuilder().build()),
      ).toString('base64url');

      expect(() => target.verifyOidcState(malformedState)).toThrow(
        'jwt malformed',
      );
    });
  });
});
