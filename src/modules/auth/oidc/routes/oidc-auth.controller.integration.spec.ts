// SPDX-License-Identifier: FSL-1.1-MIT

import { createHash } from 'node:crypto';
import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { sign } from 'jsonwebtoken';
import request from 'supertest';
import type { MockedObject, MockInstance } from 'vitest';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { JWT_HS_ALGORITHM } from '#/datasources/jwt/jwt.constants';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import {
  type INetworkService,
  NetworkService,
} from '#/datasources/network/network.service.interface';
import {
  getSecondsUntil,
  toSecondsTimestamp,
} from '#/domain/common/utils/time';
import { oidcAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { oidcStateBuilder } from '#/modules/auth/domain/entities/__tests__/oidc-state.builder';
import {
  OIDC_STATE_AUDIENCE,
  type OidcState,
} from '#/modules/auth/domain/entities/oidc-state.entity';
import {
  type Auth0JwksFixture,
  getAuth0JwksFixture,
  mockAuth0Jwks,
  signAuth0Jwt,
} from '#/modules/auth/oidc/auth0/__tests__/auth0-jwks.helper';
import { OidcStateCookieSchema } from '#/modules/auth/oidc/routes/entities/oidc-state-cookie.entity';
import { createPkcePair } from '#/modules/auth/utils/pkce.utils';
import { TestUsersModule } from '#/modules/users/__tests__/test.users.module';
import { UsersRepositoryModule } from '#/modules/users/domain/users-repository.module';
import { UsersModule } from '#/modules/users/users.module';
import { rawify } from '#/validation/entities/raw.entity';

const STATE_COOKIE_NAME = '__Host-auth_state';
const CLEARED_STATE_COOKIE = `${STATE_COOKIE_NAME}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax`;

describe('OidcAuthController', () => {
  let app: INestApplication<Server>;
  let networkService: MockedObject<INetworkService>;
  let jwtService: IJwtService;
  let fetchMock: MockInstance<typeof fetch>;

  let maxValidityPeriodInMs: number;
  let stateTtlMs: number;
  let auth0Config: {
    domain: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    audience: string;
    scope: string;
  };
  let auth0JwksFixture: Auth0JwksFixture;
  let postLoginRedirectUri: string;
  let jwtIssuer: string;
  let jwtSecret: string;

  beforeEach(() => {
    fetchMock = vi.spyOn(global, 'fetch');
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  function signAuth0Token(claims: {
    sub: string;
    exp?: number;
    iat?: number;
    nbf?: number;
    email?: string;
    email_verified?: boolean;
    amr?: Array<string>;
  }): string {
    return signAuth0Jwt({
      issuer: `https://${auth0Config.domain}/`,
      audience: auth0Config.clientId,
      kid: auth0JwksFixture.kid,
      privateKey: auth0JwksFixture.privateKey,
      payload: claims,
    });
  }

  function getStateCookie(response: request.Response): {
    cookie: string;
    state: string;
    codeVerifier: string;
  } {
    const cookie = (response.headers['set-cookie'] as unknown as Array<string>)
      .find((header) => header.startsWith(`${STATE_COOKIE_NAME}=`))
      ?.split(';')[0];
    const { state, codeVerifier } = OidcStateCookieSchema.parse(
      cookie!.slice(`${STATE_COOKIE_NAME}=`.length),
    );
    return { cookie: cookie!, state, codeVerifier };
  }

  function getS256CodeChallenge(codeVerifier: string): string {
    return createHash('sha256').update(codeVerifier).digest('base64url');
  }

  async function initApp(config: typeof configuration): Promise<void> {
    await app?.close();
    const moduleFixture: TestingModule = await createTestModule({
      config,
      modules: [
        // Both modules are overridden with the same TestUsersModule: it mocks
        // IUsersRepository, which UsersRepositoryModule exports (consumed by
        // OidcAuthService) and which UsersModule re-exports.
        {
          originalModule: UsersModule,
          testModule: TestUsersModule,
        },
        {
          originalModule: UsersRepositoryModule,
          testModule: TestUsersModule,
        },
      ],
    });

    networkService = moduleFixture.get(NetworkService);
    jwtService = moduleFixture.get(IJwtService);

    const configService: IConfigurationService = moduleFixture.get(
      IConfigurationService,
    );

    maxValidityPeriodInMs =
      configService.getOrThrow<number>('auth.maxValidityPeriodSeconds') * 1_000;
    postLoginRedirectUri = configService.getOrThrow<string>(
      'auth.postLoginRedirectUri',
    );
    stateTtlMs = configService.getOrThrow<number>('auth.stateTtlMs');
    jwtIssuer = configService.getOrThrow<string>('jwt.issuer');
    jwtSecret = configService.getOrThrow<string>('jwt.secret');
    auth0Config = {
      domain: configService.getOrThrow<string>('auth.auth0.domain'),
      clientId: configService.getOrThrow<string>('auth.auth0.clientId'),
      clientSecret: configService.getOrThrow<string>('auth.auth0.clientSecret'),
      redirectUri: configService.getOrThrow<string>('auth.auth0.redirectUri'),
      audience: configService.getOrThrow<string>('auth.auth0.audience'),
      scope: configService.getOrThrow<string>('auth.auth0.scope'),
    };
    auth0JwksFixture = getAuth0JwksFixture();

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
    mockAuth0Jwks({
      fetchMock,
      issuer: `https://${auth0Config.domain}/`,
      publicJwk: auth0JwksFixture.publicJwk,
      kid: auth0JwksFixture.kid,
    });
  }

  describe('default configuration', () => {
    beforeEach(async () => {
      vi.useFakeTimers();
      vi.resetAllMocks();

      const defaultConfiguration = configuration();
      const testConfiguration = (): typeof defaultConfiguration => ({
        ...defaultConfiguration,
        application: {
          ...defaultConfiguration.application,
          isProduction: true,
        },
        features: {
          ...defaultConfiguration.features,
          oidc_auth: true,
        },
      });

      await initApp(testConfiguration);
    });

    afterEach(async () => {
      vi.useRealTimers();
      await app?.close();
    });

    describe('GET /v1/auth/oidc/authorize', () => {
      it('should redirect to Auth0 authorization endpoint and set the state cookie', async () => {
        vi.setSystemTime(0);

        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const location = new URL(response.headers.location);
        const stateMaxAge = Math.floor(stateTtlMs / 1_000);

        expect(location.origin).toBe(`https://${auth0Config.domain}`);
        expect(location.pathname).toBe('/authorize');
        expect(location.searchParams.get('response_type')).toBe('code');
        expect(location.searchParams.get('client_id')).toBe(
          auth0Config.clientId,
        );
        expect(location.searchParams.get('redirect_uri')).toBe(
          auth0Config.redirectUri,
        );
        expect(location.searchParams.get('scope')).toBe(auth0Config.scope);
        expect(location.searchParams.get('audience')).toBe(
          auth0Config.audience,
        );
        expect(location.searchParams.get('state')).toEqual(expect.any(String));

        expect(response.headers['set-cookie']).toEqual(
          expect.arrayContaining([
            expect.stringMatching(
              new RegExp(
                `^${STATE_COOKIE_NAME}=.*; Max-Age=${stateMaxAge}; Path=/; Expires=.*; HttpOnly; Secure; SameSite=Lax$`,
              ),
            ),
          ]),
        );
      });

      it('should set SameSite=None on the state cookie if application.env is not production', async () => {
        vi.setSystemTime(0);

        const defaultConfiguration = configuration();
        const testConfiguration = (): typeof defaultConfiguration => ({
          ...defaultConfiguration,
          application: {
            ...defaultConfiguration.application,
            isProduction: false,
          },
          features: {
            ...defaultConfiguration.features,
            oidc_auth: true,
          },
        });

        await initApp(testConfiguration);
        const stateMaxAge = Math.floor(stateTtlMs / 1_000);

        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        expect(response.headers['set-cookie']).toEqual(
          expect.arrayContaining([
            expect.stringMatching(
              new RegExp(
                `^${STATE_COOKIE_NAME}=.*; Max-Age=${stateMaxAge}; Path=/; Expires=.*; HttpOnly; Secure; SameSite=None$`,
              ),
            ),
          ]),
        );
      });

      it('should send the PKCE S256 challenge and keep the verifier in the state cookie only', async () => {
        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const location = new URL(response.headers.location);
        const { state, codeVerifier } = getStateCookie(response);

        expect(state).toBe(location.searchParams.get('state'));
        expect(codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(location.searchParams.get('code_challenge_method')).toBe('S256');
        expect(location.searchParams.get('code_challenge')).toBe(
          getS256CodeChallenge(codeVerifier),
        );
        expect(response.headers.location).not.toContain(codeVerifier);
      });

      it('should generate a unique PKCE verifier on each call', async () => {
        const first = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const second = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        expect(getStateCookie(first).codeVerifier).not.toBe(
          getStateCookie(second).codeVerifier,
        );
      });

      it('should generate a unique state on each call', async () => {
        const first = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const second = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const firstState = new URL(first.headers.location).searchParams.get(
          'state',
        );
        const secondState = new URL(second.headers.location).searchParams.get(
          'state',
        );

        expect(firstState).toEqual(expect.any(String));
        expect(secondState).toEqual(expect.any(String));
        expect(firstState).not.toBe(secondState);
      });

      it('should include connection=email in the Auth0 redirect URL', async () => {
        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize?connection=email')
          .expect(302);

        const location = new URL(response.headers.location);
        expect(location.searchParams.get('connection')).toBe('email');
      });

      it('should include connection=google-oauth2 in the Auth0 redirect URL', async () => {
        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize?connection=google-oauth2')
          .expect(302);

        const location = new URL(response.headers.location);
        expect(location.searchParams.get('connection')).toBe('google-oauth2');
      });

      it('should not include connection param when not provided', async () => {
        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const location = new URL(response.headers.location);
        expect(location.searchParams.has('connection')).toBe(false);
      });

      it('should return 422 for an invalid connection value', async () => {
        await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize?connection=facebook')
          .expect(422);
      });

      it('should return 422 for an empty connection value', async () => {
        await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize?connection=')
          .expect(422);
      });

      it('should return 400 when redirect_url is cross-origin', async () => {
        await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .query({ redirect_url: 'https://evil.com/phish' })
          .expect(400)
          .expect(({ body }) => {
            expect(body.message).toContain('Invalid redirect URL');
          });
      });

      it('should return 422 when redirect_url contains control characters', async () => {
        await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .query({ redirect_url: '/settings\r\nX-Injected: true' })
          .expect(422);
      });

      it('should return 422 when redirect_url exceeds max length', async () => {
        const longUrl = `/${'a'.repeat(2048)}`;
        await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .query({ redirect_url: longUrl })
          .expect(422);
      });

      it('should return 400 when redirect_url exceeds max length once resolved', async () => {
        const longPath = `/${faker.string.alpha(2047)}`;
        await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .query({ redirect_url: longPath })
          .expect(400)
          .expect(({ body }) => {
            expect(body.message).toBe('redirect_url exceeds max length');
          });
      });
    });

    describe('GET /v1/auth/oidc/callback', () => {
      function expectErrorRedirect(
        response: request.Response,
        expectedError: string,
        expectedBaseUrl?: string,
        expectedErrorDescription?: string,
      ): void {
        expect(response.status).toBe(302);
        const location = new URL(response.headers.location);
        const redirectBase = new URL(expectedBaseUrl ?? postLoginRedirectUri);

        expect(location.origin + location.pathname).toBe(
          redirectBase.origin + redirectBase.pathname,
        );
        expect(location.searchParams.get('error')).toBe(expectedError);
        if (expectedErrorDescription) {
          expect(location.searchParams.get('error_description')).toBe(
            expectedErrorDescription,
          );
        } else {
          expect(location.searchParams.has('error_description')).toBe(false);
        }
        // State cookie should always be cleared
        expect(response.headers['set-cookie']).toEqual(
          expect.arrayContaining([CLEARED_STATE_COOKIE]),
        );
        // No session is issued on a failed callback
        expect(response.headers['set-cookie']).not.toEqual(
          expect.arrayContaining([expect.stringMatching(/^access_token=/)]),
        );
      }

      function mockSuccessfulTokenExchange(): void {
        networkService.postForm.mockResolvedValueOnce({
          status: 200,
          data: rawify({
            access_token: faker.string.alphanumeric(64),
            id_token: signAuth0Token({
              sub: faker.string.uuid(),
              email: faker.internet.email(),
              email_verified: true,
              iat: Math.floor(Date.now() / 1_000),
            }),
            token_type: 'Bearer',
            scope: faker.lorem.words(),
          }),
        });
      }

      function signState(
        state: OidcState,
        options: { secret?: string } = {},
      ): string {
        return sign(
          { ...state, aud: OIDC_STATE_AUDIENCE, iss: jwtIssuer },
          options.secret ?? jwtSecret,
          {
            algorithm: JWT_HS_ALGORITHM,
            expiresIn: Math.floor(stateTtlMs / 1_000),
          },
        );
      }

      function buildStateCookie(state: string): string {
        return `${STATE_COOKIE_NAME}=${state}.${createPkcePair().codeVerifier}`;
      }

      it('should exchange the authorization code, check the state, set the access token cookie and redirect', async () => {
        vi.setSystemTime(0);

        const expirationTime = faker.date.between({
          from: new Date(),
          to: new Date(Date.now() + maxValidityPeriodInMs),
        });

        const auth0Token = signAuth0Token({
          sub: faker.string.uuid(),
          email: faker.internet.email(),
          email_verified: true,
          exp: Math.floor(expirationTime.getTime() / 1_000),
          iat: Math.floor(Date.now() / 1_000),
        });
        const maxAge = getSecondsUntil(expirationTime);

        networkService.postForm.mockResolvedValueOnce({
          status: 200,
          data: rawify({
            access_token: faker.string.alphanumeric(64),
            id_token: auth0Token,
            token_type: 'Bearer',
            scope: faker.lorem.words(),
          }),
        });

        const authorizeResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const state = new URL(
          authorizeResponse.headers.location,
        ).searchParams.get('state');
        const { cookie: stateCookie, codeVerifier } =
          getStateCookie(authorizeResponse);

        await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .set('Cookie', stateCookie)
          .query({
            code: 'auth-code',
            state,
          })
          .expect(302)
          .expect(({ headers }) => {
            expect(headers.location).toBe(postLoginRedirectUri);

            const setCookie = headers['set-cookie'] as unknown as Array<string>;
            const accessTokenCookieRegExp = new RegExp(
              `^access_token=([^;]*); Max-Age=${maxAge}; Path=/; Expires=${expirationTime.toUTCString()}; HttpOnly; Secure; SameSite=Lax$`,
            );

            expect(setCookie).toEqual(
              expect.arrayContaining([
                expect.stringMatching(accessTokenCookieRegExp),
                CLEARED_STATE_COOKIE,
              ]),
            );

            const accessToken = setCookie
              .find((cookie) => cookie.startsWith('access_token='))
              ?.match(/^access_token=([^;]+)/)?.[1];

            expect(
              jwtService.verify<{ auth_method: string; sub: string }>(
                accessToken!,
              ),
            ).toMatchObject({
              auth_method: 'oidc',
              sub: '1',
            });
          });

        expect(networkService.postForm).toHaveBeenCalledWith({
          url: `https://${auth0Config.domain}/oauth/token`,
          data: {
            grant_type: 'authorization_code',
            client_id: auth0Config.clientId,
            client_secret: auth0Config.clientSecret,
            code: 'auth-code',
            code_verifier: codeVerifier,
            redirect_uri: auth0Config.redirectUri,
          },
        });
      });

      it('should redirect with authentication_failed when Auth0 rejects the PKCE verifier', async () => {
        networkService.postForm.mockRejectedValueOnce(
          new NetworkResponseError(
            new URL(`https://${auth0Config.domain}/oauth/token`),
            new Response(null, { status: 400 }),
            {
              error: 'invalid_grant',
              error_description: 'Failed to verify code verifier',
            },
          ),
        );

        const authorizeResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);
        const { cookie, state } = getStateCookie(authorizeResponse);

        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .set('Cookie', cookie)
          .query({ code: faker.string.alphanumeric(32), state });

        expectErrorRedirect(response, 'authentication_failed');
      });

      it('should redirect with error when there is no state cookie', async () => {
        const authorizeResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);
        const { state } = getStateCookie(authorizeResponse);

        // A valid code and state replayed from another browser, without the
        // cookie that holds the PKCE verifier.
        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .query({ code: faker.string.alphanumeric(32), state });

        expectErrorRedirect(response, 'invalid_request');
        expect(networkService.postForm).not.toHaveBeenCalled();
      });

      it('should redirect with error when the state cookie has no PKCE verifier', async () => {
        const authorizeResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);
        const { state } = getStateCookie(authorizeResponse);

        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .set('Cookie', `${STATE_COOKIE_NAME}=${state}`)
          .query({ code: faker.string.alphanumeric(32), state });

        expectErrorRedirect(response, 'invalid_request');
        expect(networkService.postForm).not.toHaveBeenCalled();
      });

      it('should redirect with authentication_failed when the token verification fails', async () => {
        const invalidToken = sign(
          { sub: faker.string.uuid() },
          'wrong-signing-secret',
          { algorithm: 'HS256' },
        );

        networkService.postForm.mockResolvedValueOnce({
          status: 200,
          data: rawify({
            access_token: faker.string.alphanumeric(64),
            refresh_token: 'auth0-refresh-token',
            id_token: invalidToken,
            token_type: 'Bearer',
          }),
        });

        const authorizeResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const state = new URL(
          authorizeResponse.headers.location,
        ).searchParams.get('state');
        const { cookie: stateCookie } = getStateCookie(authorizeResponse);

        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .set('Cookie', stateCookie)
          .query({
            code: 'auth-code',
            state,
          });

        expectErrorRedirect(response, 'authentication_failed');
      });

      it('should redirect with error when the state does not match', async () => {
        const authorizeResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const { cookie: stateCookie } = getStateCookie(authorizeResponse);

        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .set('Cookie', stateCookie)
          .query({
            code: 'auth-code',
            state: 'wrong-state',
          });

        expectErrorRedirect(response, 'invalid_request');
        expect(networkService.postForm).not.toHaveBeenCalled();
      });

      it('should redirect with error when code is missing', async () => {
        const authorizeResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const { cookie: stateCookie } = getStateCookie(authorizeResponse);

        const state = new URL(
          authorizeResponse.headers.location,
        ).searchParams.get('state');

        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .set('Cookie', stateCookie)
          .query({ state });

        expectErrorRedirect(response, 'invalid_request');
        expect(networkService.postForm).not.toHaveBeenCalled();
      });

      it('should redirect with error and error_description when the OIDC provider returns an error with description', async () => {
        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .query({
            error: 'access_denied',
            error_description: 'User denied access',
          });

        expectErrorRedirect(
          response,
          'access_denied',
          undefined,
          'User denied access',
        );
        expect(networkService.postForm).not.toHaveBeenCalled();
      });

      it('should redirect with authentication_failed when Auth0 token exp exceeds max validity', async () => {
        vi.setSystemTime(0);

        const farFutureExp =
          Math.floor(Date.now() / 1_000) + maxValidityPeriodInMs / 1_000 + 3600;
        const auth0Token = signAuth0Token({
          sub: faker.string.uuid(),
          exp: farFutureExp,
          iat: Math.floor(Date.now() / 1_000),
        });

        networkService.postForm.mockResolvedValueOnce({
          status: 200,
          data: rawify({
            access_token: faker.string.alphanumeric(64),
            id_token: auth0Token,
            token_type: 'Bearer',
          }),
        });

        const authorizeResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const state = new URL(
          authorizeResponse.headers.location,
        ).searchParams.get('state');
        const { cookie: stateCookie } = getStateCookie(authorizeResponse);

        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .set('Cookie', stateCookie)
          .query({
            code: 'auth-code',
            state,
          });

        expectErrorRedirect(response, 'authentication_failed');
      });

      it('should redirect to the custom redirect_url after login', async () => {
        vi.setSystemTime(0);

        const customRedirectUrl = new URL(
          `/${faker.word.noun()}`,
          postLoginRedirectUri,
        ).toString();
        const expirationTime = faker.date.between({
          from: new Date(),
          to: new Date(Date.now() + maxValidityPeriodInMs),
        });

        const auth0Token = signAuth0Token({
          sub: faker.string.uuid(),
          email: faker.internet.email(),
          email_verified: true,
          exp: Math.floor(expirationTime.getTime() / 1_000),
          iat: Math.floor(Date.now() / 1_000),
        });

        networkService.postForm.mockResolvedValueOnce({
          status: 200,
          data: rawify({
            access_token: faker.string.alphanumeric(64),
            id_token: auth0Token,
            token_type: 'Bearer',
            scope: faker.lorem.words(),
          }),
        });

        const authorizeResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .query({ redirect_url: customRedirectUrl })
          .expect(302);

        const state = new URL(
          authorizeResponse.headers.location,
        ).searchParams.get('state');
        const { cookie: stateCookie } = getStateCookie(authorizeResponse);

        await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .set('Cookie', stateCookie)
          .query({
            code: 'auth-code',
            state,
          })
          .expect(302)
          .expect(({ headers }) => {
            expect(headers.location).toBe(customRedirectUrl);
          });
      });

      it('should redirect errors to the custom redirect_url from state when provider returns error', async () => {
        const customRedirectUrl = new URL(
          `/${faker.word.noun()}`,
          postLoginRedirectUri,
        ).toString();

        const authorizeResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .query({ redirect_url: customRedirectUrl })
          .expect(302);

        const { cookie: stateCookie } = getStateCookie(authorizeResponse);

        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .set('Cookie', stateCookie)
          .query({
            error: 'access_denied',
            error_description: 'User denied access',
          });

        expectErrorRedirect(
          response,
          'access_denied',
          customRedirectUrl,
          'User denied access',
        );
        expect(networkService.postForm).not.toHaveBeenCalled();
      });

      describe('state integrity', () => {
        it('should reject a state whose payload was changed', async () => {
          const authorizeResponse = await request(app.getHttpServer())
            .get('/v1/auth/oidc/authorize')
            .expect(302);
          const { state, codeVerifier } = getStateCookie(authorizeResponse);
          const [header, , signature] = state.split('.');
          const forgedPayload = Buffer.from(
            JSON.stringify({
              ...oidcStateBuilder()
                .with('redirectUrl', faker.internet.url())
                .with('elevate', true)
                .build(),
              aud: OIDC_STATE_AUDIENCE,
              iss: jwtIssuer,
              exp:
                toSecondsTimestamp(new Date()) + Math.floor(stateTtlMs / 1_000),
            }),
          ).toString('base64url');
          const forgedState = `${header}.${forgedPayload}.${signature}`;

          const response = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set(
              'Cookie',
              `${STATE_COOKIE_NAME}=${forgedState}.${codeVerifier}`,
            )
            .query({ code: faker.string.alphanumeric(32), state: forgedState });

          expectErrorRedirect(response, 'invalid_request');
          expect(networkService.postForm).not.toHaveBeenCalled();
        });

        it('should reject a state signed with another secret', async () => {
          const forgedState = signState(
            oidcStateBuilder()
              .with('redirectUrl', faker.internet.url())
              .with('elevate', true)
              .build(),
            { secret: faker.string.alphanumeric(32) },
          );

          const response = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set('Cookie', buildStateCookie(forgedState))
            .query({ code: faker.string.alphanumeric(32), state: forgedState });

          expectErrorRedirect(response, 'invalid_request');
          expect(networkService.postForm).not.toHaveBeenCalled();
        });

        it('should reject an unsigned state', async () => {
          const unsignedState = Buffer.from(
            JSON.stringify(
              oidcStateBuilder()
                .with('redirectUrl', faker.internet.url())
                .build(),
            ),
          ).toString('base64url');

          const response = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set(
              'Cookie',
              `${STATE_COOKIE_NAME}=${unsignedState}.${createPkcePair().codeVerifier}`,
            )
            .query({
              code: faker.string.alphanumeric(32),
              state: unsignedState,
            });

          expectErrorRedirect(response, 'invalid_request');
          expect(networkService.postForm).not.toHaveBeenCalled();
        });

        it('should reject an expired state', async () => {
          vi.setSystemTime(0);
          const authorizeResponse = await request(app.getHttpServer())
            .get('/v1/auth/oidc/authorize')
            .expect(302);
          const { cookie, state } = getStateCookie(authorizeResponse);

          vi.setSystemTime(stateTtlMs);
          const response = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set('Cookie', cookie)
            .query({ code: faker.string.alphanumeric(32), state });

          expectErrorRedirect(response, 'invalid_request');
          expect(networkService.postForm).not.toHaveBeenCalled();
        });

        it('should accept a state just before it expires', async () => {
          vi.setSystemTime(0);
          mockSuccessfulTokenExchange();
          const authorizeResponse = await request(app.getHttpServer())
            .get('/v1/auth/oidc/authorize')
            .expect(302);
          const { cookie, state } = getStateCookie(authorizeResponse);

          vi.setSystemTime(stateTtlMs - 1_000);
          await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set('Cookie', cookie)
            .query({ code: faker.string.alphanumeric(32), state })
            .expect(302)
            .expect(({ headers }) => {
              expect(headers.location).toBe(postLoginRedirectUri);
              expect(headers['set-cookie']).toEqual(
                expect.arrayContaining([
                  expect.stringMatching(/^access_token=/),
                ]),
              );
            });
        });

        it('should reject a session token used as the state', async () => {
          const accessToken = jwtService.sign(
            oidcAuthPayloadDtoBuilder().build(),
          );

          const response = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set('Cookie', buildStateCookie(accessToken))
            .query({ code: faker.string.alphanumeric(32), state: accessToken });

          expectErrorRedirect(response, 'invalid_request');
          expect(networkService.postForm).not.toHaveBeenCalled();
        });

        it.each([
          ['access_denied', { error: 'access_denied' }],
          ['invalid_request', { code: faker.string.alphanumeric(32) }],
        ])(
          'should redirect with %s to the default destination when the state cookie is malformed',
          async (expectedError, query) => {
            const malformedState = [
              faker.string.alphanumeric(16),
              faker.string.alphanumeric(16),
              faker.string.alphanumeric(16),
            ].join('.');

            const response = await request(app.getHttpServer())
              .get('/v1/auth/oidc/callback')
              .set('Cookie', buildStateCookie(malformedState))
              .query(query);

            expectErrorRedirect(response, expectedError);
            expect(networkService.postForm).not.toHaveBeenCalled();
          },
        );

        it('should redirect with invalid_request when the matching state is malformed', async () => {
          const malformedState = [
            faker.string.alphanumeric(16),
            faker.string.alphanumeric(16),
            faker.string.alphanumeric(16),
          ].join('.');

          const response = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set('Cookie', buildStateCookie(malformedState))
            .query({
              code: faker.string.alphanumeric(32),
              state: malformedState,
            });

          expectErrorRedirect(response, 'invalid_request');
          expect(networkService.postForm).not.toHaveBeenCalled();
        });
      });

      describe('redirect destination', () => {
        let disallowedRedirectUrl: string;

        beforeEach(() => {
          disallowedRedirectUrl = `https://${faker.internet.domainName()}/${faker.word.noun()}`;
        });

        it('should fall back to the default destination after sign-in when the state destination is not allowed', async () => {
          mockSuccessfulTokenExchange();
          const state = signState(
            oidcStateBuilder()
              .with('redirectUrl', disallowedRedirectUrl)
              .build(),
          );

          await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set('Cookie', buildStateCookie(state))
            .query({ code: faker.string.alphanumeric(32), state })
            .expect(302)
            .expect(({ headers }) => {
              expect(headers.location).toBe(postLoginRedirectUri);
            });
        });

        it('should fall back to the default destination on a provider error when the state destination is not allowed', async () => {
          const state = signState(
            oidcStateBuilder()
              .with('redirectUrl', disallowedRedirectUrl)
              .build(),
          );

          const response = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set('Cookie', buildStateCookie(state))
            .query({ error: 'access_denied' });

          expectErrorRedirect(response, 'access_denied');
        });

        it('should fall back to the default destination on a failed sign-in when the state destination is not allowed', async () => {
          networkService.postForm.mockRejectedValueOnce(
            new NetworkResponseError(
              new URL(`https://${auth0Config.domain}/oauth/token`),
              new Response(null, { status: 400 }),
            ),
          );
          const state = signState(
            oidcStateBuilder()
              .with('redirectUrl', disallowedRedirectUrl)
              .build(),
          );

          const response = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set('Cookie', buildStateCookie(state))
            .query({ code: faker.string.alphanumeric(32), state });

          expectErrorRedirect(response, 'authentication_failed');
        });
      });

      describe('two tabs signing in', () => {
        async function startSignIn(): Promise<{
          cookie: string;
          state: string;
        }> {
          const response = await request(app.getHttpServer())
            .get('/v1/auth/oidc/authorize')
            .expect(302);
          return getStateCookie(response);
        }

        it('should complete the most recent sign-in when it returns first, then reject the older one', async () => {
          const firstTab = await startSignIn();
          // The browser keeps only the most recent state cookie.
          const secondTab = await startSignIn();

          mockSuccessfulTokenExchange();
          await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set('Cookie', secondTab.cookie)
            .query({
              code: faker.string.alphanumeric(32),
              state: secondTab.state,
            })
            .expect(302)
            .expect(({ headers }) => {
              expect(headers.location).toBe(postLoginRedirectUri);
              expect(headers['set-cookie']).toEqual(
                expect.arrayContaining([
                  expect.stringMatching(/^access_token=/),
                ]),
              );
            });
          // The callback cleared the state cookie.
          const firstTabResponse = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .query({
              code: faker.string.alphanumeric(32),
              state: firstTab.state,
            });

          expectErrorRedirect(firstTabResponse, 'invalid_request');
          expect(networkService.postForm).toHaveBeenCalledTimes(1);
        });

        it('should reject both sign-ins when the older one returns first', async () => {
          const firstTab = await startSignIn();
          const secondTab = await startSignIn();

          const firstTabResponse = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .set('Cookie', secondTab.cookie)
            .query({
              code: faker.string.alphanumeric(32),
              state: firstTab.state,
            });
          const secondTabResponse = await request(app.getHttpServer())
            .get('/v1/auth/oidc/callback')
            .query({
              code: faker.string.alphanumeric(32),
              state: secondTab.state,
            });

          expectErrorRedirect(firstTabResponse, 'invalid_request');
          expectErrorRedirect(secondTabResponse, 'invalid_request');
          expect(networkService.postForm).not.toHaveBeenCalled();
        });
      });
    });

    describe('step-up authentication', () => {
      const MULTI_FACTOR_ACR =
        'http://schemas.openid.net/pape/policies/2007/06/multi-factor';
      // A realistic clock: epoch 0 would make the stamp itself 0 and hide
      // whether it was written at all.
      const NOW_MS = 1_764_000_000_000;
      const NOW_SECONDS = Math.floor(NOW_MS / 1_000);

      /**
       * Drives a full authorize -> callback round-trip and returns the minted
       * session payload, or `undefined` when the callback rejected.
       */
      async function roundTrip({
        elevate,
        amr,
        priorSessionExp,
      }: {
        elevate: boolean;
        amr?: Array<string>;
        /** When set, the callback arrives with a live session cookie expiring then. */
        priorSessionExp?: Date;
      }): Promise<Record<string, unknown> | undefined> {
        vi.setSystemTime(NOW_MS);

        const auth0Token = signAuth0Token({
          sub: faker.string.uuid(),
          email: faker.internet.email(),
          email_verified: true,
          iat: Math.floor(Date.now() / 1_000),
          amr,
        });

        networkService.postForm.mockResolvedValueOnce({
          status: 200,
          data: rawify({
            access_token: faker.string.alphanumeric(64),
            id_token: auth0Token,
            token_type: 'Bearer',
            scope: faker.lorem.words(),
          }),
        });

        const authorizeResponse = await request(app.getHttpServer())
          .get(`/v1/auth/oidc/authorize${elevate ? '?elevate=true' : ''}`)
          .expect(302);

        const state = new URL(
          authorizeResponse.headers.location,
        ).searchParams.get('state');
        const { cookie: stateCookie } = getStateCookie(authorizeResponse);

        const cookies = [stateCookie];
        if (priorSessionExp) {
          const priorToken = jwtService.sign({
            ...oidcAuthPayloadDtoBuilder().build(),
            exp: priorSessionExp,
          });
          cookies.push(`access_token=${priorToken}`);
        }

        const callbackResponse = await request(app.getHttpServer())
          .get('/v1/auth/oidc/callback')
          .set('Cookie', cookies)
          .query({ code: 'auth-code', state })
          .expect(302);

        const accessToken = (
          callbackResponse.headers['set-cookie'] as unknown as Array<string>
        )
          ?.find((cookie) => cookie.startsWith('access_token='))
          ?.match(/^access_token=([^;]+)/)?.[1];

        if (!accessToken) {
          return undefined;
        }

        return jwtService.verify<Record<string, unknown>>(accessToken);
      }

      it('should request the multi-factor acr_values when elevating', async () => {
        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize?elevate=true')
          .expect(302);

        const location = new URL(response.headers.location);
        expect(location.searchParams.get('acr_values')).toBe(MULTI_FACTOR_ACR);
      });

      it('should not request acr_values on a plain login', async () => {
        const response = await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .expect(302);

        const location = new URL(response.headers.location);
        expect(location.searchParams.has('acr_values')).toBe(false);
      });

      it('should return 422 for a non-boolean elevate value', async () => {
        await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize?elevate=yes')
          .expect(422);
      });

      it('should elevate the session when the provider performed MFA', async () => {
        // Strictly inside the configured max-validity window — which the test
        // configuration randomizes per run — so the carry-over, not the bound,
        // decides the elevated token's expiry.
        const remainingSeconds = Math.max(
          1,
          Math.floor(maxValidityPeriodInMs / 1_000 / 2),
        );
        const payload = await roundTrip({
          elevate: true,
          amr: ['mfa'],
          priorSessionExp: new Date(NOW_MS + remainingSeconds * 1_000),
        });

        expect(payload).toMatchObject({
          auth_method: 'oidc',
          mfa_verified_at: NOW_SECONDS,
          // The prior session's expiry is carried over, not extended.
          exp: NOW_SECONDS + remainingSeconds,
        });
      });

      // A step-up elevates an existing session; with none to elevate — it
      // expired while the user was on the challenge page — the callback fails
      // instead of minting a fresh session.
      it('should refuse to elevate when there is no session to elevate', async () => {
        const payload = await roundTrip({ elevate: true, amr: ['mfa'] });

        expect(payload).toBeUndefined();
      });

      it('should refuse to elevate when the provider did not perform MFA', async () => {
        // acr_values is inert unless the tenant's post-login Action acts on
        // it, so the callback must not take the redirect at face value.
        const payload = await roundTrip({ elevate: true, amr: ['pwd'] });

        expect(payload).toBeUndefined();
      });

      it('should refuse to elevate when the token carries no amr', async () => {
        const payload = await roundTrip({ elevate: true, amr: undefined });

        expect(payload).toBeUndefined();
      });

      it('should stamp a plain login that performed MFA, since MFA is mandatory', async () => {
        const payload = await roundTrip({ elevate: false, amr: ['mfa'] });

        expect(payload).toMatchObject({ mfa_verified_at: NOW_SECONDS });
      });

      it('should not stamp a login whose token carries no amr', async () => {
        const payload = await roundTrip({ elevate: false, amr: undefined });

        expect(payload).toBeDefined();
        expect(payload?.mfa_verified_at).toBeUndefined();
      });
    });
  });

  describe('rate limiting', () => {
    beforeEach(async () => {
      vi.resetAllMocks();

      const defaultConfiguration = configuration();
      const testConfiguration = (): typeof defaultConfiguration => ({
        ...defaultConfiguration,
        application: {
          ...defaultConfiguration.application,
          isProduction: true,
        },
        auth: {
          ...defaultConfiguration.auth,
          rateLimit: {
            max: 1,
            windowSeconds: 60,
          },
        },
        features: {
          ...defaultConfiguration.features,
          oidc_auth: true,
        },
      });

      await initApp(testConfiguration);
    });

    afterEach(async () => {
      await app?.close();
    });

    it('should return 429 when rate limit is exceeded on /v1/auth/oidc/authorize', async () => {
      await request(app.getHttpServer())
        .get('/v1/auth/oidc/authorize')
        .expect(302);

      await request(app.getHttpServer())
        .get('/v1/auth/oidc/authorize')
        .expect(429);
    });

    it('should return 429 when rate limit is exceeded on /v1/auth/oidc/callback', async () => {
      await request(app.getHttpServer())
        .get('/v1/auth/oidc/callback')
        .query({ error: 'access_denied' })
        .expect(302);

      await request(app.getHttpServer())
        .get('/v1/auth/oidc/callback')
        .query({ error: 'access_denied' })
        .expect(429);
    });
  });

  describe('allowedRedirectDomain is present', () => {
    const allowedDomain = '5afe.dev';

    describe('non-production environment', () => {
      beforeEach(async () => {
        const defaultConfiguration = configuration();
        const testConfiguration = (): typeof defaultConfiguration => ({
          ...defaultConfiguration,
          application: {
            ...defaultConfiguration.application,
            isProduction: false,
          },
          auth: {
            ...defaultConfiguration.auth,
            postLoginRedirectUri: `https://app.${allowedDomain}/welcome`,
            allowedRedirectDomain: allowedDomain,
          },
          features: {
            ...defaultConfiguration.features,
            oidc_auth: true,
          },
        });

        await initApp(testConfiguration);
      });

      afterEach(async () => {
        vi.useRealTimers();
        await app?.close();
      });

      it('should accept a subdomain of the allowed domain', async () => {
        const redirectUrl = `https://preview.${allowedDomain}/settings`;

        await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .query({ redirect_url: redirectUrl })
          .expect(302);
      });

      it('should reject a different domain', async () => {
        await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .query({ redirect_url: 'https://evil.com/phish' })
          .expect(400)
          .expect(({ body }) => {
            expect(body.message).toContain('Invalid redirect URL');
          });
      });
    });

    describe('production environment', () => {
      afterEach(async () => {
        vi.useRealTimers();
        await app?.close();
      });

      it('should reject a domain of the allowed domain if not exact post-login url match', async () => {
        const defaultConfiguration = configuration();
        const testConfiguration = (): typeof defaultConfiguration => ({
          ...defaultConfiguration,
          application: {
            ...defaultConfiguration.application,
            isProduction: true,
          },
          auth: {
            ...defaultConfiguration.auth,
            postLoginRedirectUri: `https://app.${allowedDomain}/welcome`,
            allowedRedirectDomain: allowedDomain,
          },
          features: {
            ...defaultConfiguration.features,
            oidc_auth: true,
          },
        });

        await initApp(testConfiguration);
        const redirectUrl = `https://preview.${allowedDomain}/settings`;

        await request(app.getHttpServer())
          .get('/v1/auth/oidc/authorize')
          .query({ redirect_url: redirectUrl })
          .expect(400);
      });
    });
  });
});
