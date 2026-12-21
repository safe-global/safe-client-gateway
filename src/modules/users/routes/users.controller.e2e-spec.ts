// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { type Address, getAddress } from 'viem';
import {
  generatePrivateKey,
  type PrivateKeyAccount,
  privateKeyToAccount,
} from 'viem/accounts';
import { createSiweMessage, generateSiweNonce } from 'viem/siwe';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import { checkGuardIsApplied } from '#/__tests__/util/check-guard';
import { createWalletUserSession } from '#/__tests__/util/user-fixtures';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration, {
  accountMutationOrigin,
} from '#/config/entities/__tests__/configuration';
import type { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheService } from '#/datasources/cache/cache.service.interface';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { getEnumKey } from '#/domain/common/utils/enum';
import {
  oidcAuthPayloadDtoBuilder,
  siweAuthPayloadDtoBuilder,
} from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { siweMessageBuilder } from '#/modules/siwe/domain/entities/__tests__/siwe-message.builder';
import { UserStatus } from '#/modules/users/domain/entities/user.entity';
import { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import {
  AccountAuthorizationAction,
  type AccountAuthorizationChallengeResponse,
  AccountAuthorizationHeader,
  type AccountAuthorizationRequest,
} from '#/modules/users/routes/entities/account-authorization.entity';
import { AccountAuthorizationRateLimitGuard } from '#/modules/users/routes/guards/account-authorization-rate-limit.guard';
import { AccountOriginGuard } from '#/modules/users/routes/guards/account-origin.guard';
import { UsersController } from '#/modules/users/routes/users.controller';
import { fakeEmailAddress } from '#/validation/entities/schemas/__tests__/email-address.builder';

describe('UsersController', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let usersRepository: IUsersRepository;
  let cacheService: FakeCacheService;
  let maxValidityPeriodInMs: number;

  beforeEach(async () => {
    vi.resetAllMocks();

    const defaultConfiguration = configuration();
    const testConfiguration = (): typeof defaultConfiguration => ({
      ...defaultConfiguration,
      features: {
        ...defaultConfiguration.features,
        auth: true,
        users: true,
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
      overridePostgresV2: false,
      modules: [
        {
          originalModule: NotificationsRepositoryV2Module,
          testModule: TestNotificationsRepositoryV2Module,
        },
      ],
    });

    jwtService = moduleFixture.get<IJwtService>(IJwtService);
    usersRepository = moduleFixture.get<IUsersRepository>(IUsersRepository);
    cacheService = moduleFixture.get(CacheService);
    const configService: IConfigurationService = moduleFixture.get(
      IConfigurationService,
    );
    maxValidityPeriodInMs =
      configService.getOrThrow<number>('auth.maxValidityPeriodSeconds') * 1_000;

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterAll(async () => {
    await app.close();
  });

  async function approve(
    accessToken: string,
    signer: PrivateKeyAccount,
    action: AccountAuthorizationRequest,
  ): Promise<Record<string, string>> {
    const response = await request(app.getHttpServer())
      .post('/v1/users/authorization-challenges')
      .set('Origin', accountMutationOrigin)
      .set('Cookie', [`access_token=${accessToken}`])
      .send(action)
      .expect(201);
    const challenge: AccountAuthorizationChallengeResponse = response.body;
    return {
      [AccountAuthorizationHeader.Challenge]: challenge.challengeId,
      [AccountAuthorizationHeader.Signature]: await signer.signMessage({
        message: challenge.message,
      }),
    };
  }

  async function getWalletProof(
    signer: PrivateKeyAccount,
  ): Promise<{ message: string; signature: string }> {
    const response = await request(app.getHttpServer())
      .get('/v1/auth/nonce')
      .expect(200);
    const message = createSiweMessage(
      siweMessageBuilder()
        .with('address', signer.address)
        .with('nonce', response.body.nonce)
        .with('expirationTime', new Date(Date.now() + maxValidityPeriodInMs))
        .build(),
    );
    return { message, signature: await signer.signMessage({ message }) };
  }

  it('should require authentication for every endpoint', () => {
    const { prototype } = UsersController;
    const handlers = Object.getOwnPropertyNames(prototype)
      .filter((name) => name !== 'constructor')
      .map((name) => Reflect.get(prototype, name));

    expect(handlers).toHaveLength(6);
    for (const fn of handlers) {
      checkGuardIsApplied(AuthGuard, fn);
    }
  });

  it('should check the origin of every account write', () => {
    const { prototype } = UsersController;
    const writes = [
      prototype.delete,
      prototype.issueAuthorizationChallenge,
      prototype.createWithWallet,
      prototype.addWalletToUser,
      prototype.deleteWalletFromUser,
    ];

    for (const fn of writes) {
      checkGuardIsApplied(AccountOriginGuard, fn);
    }
  });

  it('should rate limit authorization challenges', () => {
    checkGuardIsApplied(
      AccountAuthorizationRateLimitGuard,
      UsersController.prototype.issueAuthorizationChallenge,
    );
  });

  describe('POST /v1/users/authorization-challenges', () => {
    it('should return a 403 for an OIDC session', async () => {
      const accessToken = jwtService.sign(oidcAuthPayloadDtoBuilder().build());

      await request(app.getHttpServer())
        .post('/v1/users/authorization-challenges')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ action: AccountAuthorizationAction.DeleteAccount })
        .expect(403)
        .expect(({ body }) =>
          expect(body.message).toBe('siwe_session_required'),
        );
    });

    it('should return a 403 for an untrusted origin', async () => {
      const owner = privateKeyToAccount(generatePrivateKey());
      const accessToken = await createWalletUserSession(
        app,
        jwtService,
        owner.address,
      );

      await request(app.getHttpServer())
        .post('/v1/users/authorization-challenges')
        .set('Origin', faker.internet.url({ appendSlash: false }))
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ action: AccountAuthorizationAction.DeleteAccount })
        .expect(403)
        .expect(({ body }) => expect(body.message).toBe('untrusted_origin'));
    });
  });

  describe('GET /v1/users', () => {
    it('should return the user with wallets without an origin or fresh approval', async () => {
      const owner = privateKeyToAccount(generatePrivateKey());
      const accessToken = await createWalletUserSession(
        app,
        jwtService,
        owner.address,
      );

      await request(app.getHttpServer())
        .get('/v1/users')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect(({ body }) =>
          expect(body).toEqual({
            id: expect.any(Number),
            status: getEnumKey(UserStatus, UserStatus.ACTIVE),
            wallets: [{ id: expect.any(Number), address: owner.address }],
          }),
        );
    });

    // Note: we could extensively test JWT validity but it is covered in the AuthGuard tests
    it('should return a 403 if not authenticated', async () => {
      await request(app.getHttpServer()).get('/v1/users').expect(403).expect({
        statusCode: 403,
        message: 'Forbidden resource',
        error: 'Forbidden',
      });
    });

    it('should return a 403 is the AuthPayload is empty', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', undefined as unknown as Address)
        .build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .get('/v1/users')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('should return a 404 if the wallet is not found', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .get('/v1/users')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(404)
        .expect({
          statusCode: 404,
          message: 'User not found.',
          error: 'Not Found',
        });
    });
  });

  describe('DELETE /v1/users', () => {
    it('should consume a deletion approval once across concurrent requests', async () => {
      const owner = privateKeyToAccount(generatePrivateKey());
      const accessToken = await createWalletUserSession(
        app,
        jwtService,
        owner.address,
      );
      const approval = await approve(accessToken, owner, {
        action: AccountAuthorizationAction.DeleteAccount,
      });

      await app.listen(0);
      const server = app.getHttpServer();
      const send = () =>
        request(server)
          .delete('/v1/users')
          .set('Origin', accountMutationOrigin)
          .set('Cookie', [`access_token=${accessToken}`])
          .set(approval);
      const results = await Promise.all([send(), send()]);
      expect(results.map(({ status }) => status).sort()).toEqual([200, 403]);
      expect(results.find(({ status }) => status === 403)?.body.message).toBe(
        'account_authorization_required',
      );

      await request(app.getHttpServer())
        .get('/v1/users')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(404);
    });

    it('requires recent MFA for OIDC account deletion', async () => {
      const userId = await usersRepository.findOrCreateByExtUserIdAndEmail(
        faker.string.uuid(),
        fakeEmailAddress(),
      );
      const auth = oidcAuthPayloadDtoBuilder()
        .with('sub', String(userId))
        .build();
      const stale = jwtService.sign({ ...auth, mfa_verified_at: undefined });

      await request(app.getHttpServer())
        .delete('/v1/users')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${stale}`])
        .expect(403)
        .expect(({ body }) => expect(body.message).toBe('elevation_required'));

      const fresh = jwtService.sign(auth);
      await request(app.getHttpServer())
        .delete('/v1/users')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${fresh}`])
        .expect(200);
    });

    // Note: we could extensively test JWT validity but it is covered in the AuthGuard tests
    it('should return a 403 if not authenticated', async () => {
      await request(app.getHttpServer())
        .delete('/v1/users')
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('should return a 403 is the AuthPayload is empty', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', undefined as unknown as Address)
        .build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .delete('/v1/users')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('should return a 404 after approval if the account no longer exists', async () => {
      const owner = privateKeyToAccount(generatePrivateKey());
      const accessToken = jwtService.sign(
        siweAuthPayloadDtoBuilder()
          .with('signer_address', owner.address)
          .build(),
      );
      const approval = await approve(accessToken, owner, {
        action: AccountAuthorizationAction.DeleteAccount,
      });

      await request(app.getHttpServer())
        .delete('/v1/users')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .set(approval)
        .expect(404)
        .expect({
          statusCode: 404,
          message: 'User not found.',
          error: 'Not Found',
        });
    });
  });

  describe('POST /v1/users/wallet', () => {
    it.each([
      undefined,
      'null',
      `${accountMutationOrigin}/some-path`,
      `${accountMutationOrigin}.example`,
      `${accountMutationOrigin}:8443`,
      `${accountMutationOrigin}, ${accountMutationOrigin}`,
    ])('rejects an untrusted enrollment origin (%s)', async (origin) => {
      const auth = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(auth);
      const enrollment = request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Cookie', [`access_token=${accessToken}`]);
      if (origin !== undefined) {
        enrollment.set('Origin', origin);
      }
      await enrollment
        .expect(403)
        .expect(({ body }) => expect(body.message).toBe('untrusted_origin'));
    });

    it('should create a user with a wallet', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(201)
        .expect(({ body }) =>
          expect(body).toEqual({
            id: expect.any(Number),
          }),
        );
    });

    // Note: we could extensively test JWT validity but it is covered in the AuthGuard tests
    it('should return a 403 if not authenticated', async () => {
      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('should return a 403 is the AuthPayload is empty', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', undefined as unknown as Address)
        .build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('should return a 409 if the wallet already exists', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(409)
        .expect({
          statusCode: 409,
          message:
            'A wallet with the same address already exists. Wallet=' +
            authPayloadDto.signer_address,
          error: 'Conflict',
        });
    });
  });

  describe('POST /v1/users/wallet/add', () => {
    it('requires both signatures and verifies the origin before linking a wallet', async () => {
      const owner = privateKeyToAccount(generatePrivateKey());
      const newWallet = privateKeyToAccount(generatePrivateKey());
      const accessToken = await createWalletUserSession(
        app,
        jwtService,
        owner.address,
      );
      const cookie = [`access_token=${accessToken}`];
      const action = {
        action: AccountAuthorizationAction.LinkWallet,
        walletAddress: newWallet.address,
      };

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', cookie)
        .send(await getWalletProof(newWallet))
        .expect(403)
        .expect(({ body }) =>
          expect(body.message).toBe('account_authorization_required'),
        );

      const proof = await getWalletProof(newWallet);
      const approval = await approve(accessToken, owner, action);
      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', faker.internet.url({ appendSlash: false }))
        .set('Cookie', cookie)
        .set(approval)
        .send(proof)
        .expect(403)
        .expect(({ body }) => expect(body.message).toBe('untrusted_origin'));

      await request(app.getHttpServer())
        .get('/v1/users')
        .set('Cookie', cookie)
        .expect(200)
        .expect(({ body }) =>
          expect(body.wallets).toEqual([
            { id: expect.any(Number), address: owner.address },
          ]),
        );

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', cookie)
        .set(approval)
        .send(proof)
        .expect(201)
        .expect(({ body }) => expect(body.id).toEqual(expect.any(Number)));

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', cookie)
        .set(approval)
        .send(await getWalletProof(newWallet))
        .expect(403)
        .expect(({ body }) =>
          expect(body.message).toBe('account_authorization_required'),
        );
    });

    it('should return a 403 if not authenticated', async () => {
      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('should return a 403 is the AuthPayload is empty', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', undefined as unknown as Address)
        .build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('should return a 422 if payload is invalid and not clear the nonce', async () => {
      const nonceResponse = await request(app.getHttpServer()).get(
        '/v1/auth/nonce',
      );
      const nonce: string = nonceResponse.body.nonce;
      const cacheDir = new CacheDir(`auth_nonce_${nonce}`, '');

      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({})
        .expect(422)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            statusCode: 422,
            code: 'invalid_type',
            expected: 'string',
            path: ['message'],
          }),
        );
      await expect(cacheService.hGet(cacheDir)).resolves.toBe(nonce);
    });

    it('should return a 401 if message is missing an issued-at and not clear the nonce', async () => {
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const nonceResponse = await request(app.getHttpServer()).get(
        '/v1/auth/nonce',
      );
      const nonce: string = nonceResponse.body.nonce;
      const cacheDir = new CacheDir(`auth_nonce_${nonce}`, '');
      const expirationTime = new Date(Date.now() + maxValidityPeriodInMs);
      const messageObj = siweMessageBuilder()
        .with('address', signer.address)
        .with('nonce', nonce)
        .with('issuedAt', undefined)
        .with('expirationTime', expirationTime)
        .build();
      // We cannot use createSiweMessage here because it assigns a default issuedAt value
      const message = `${messageObj.scheme}://${messageObj.domain} wants you to sign in with your Ethereum account:
${messageObj.address}

${messageObj.statement}

URI: ${messageObj.uri}
Version: ${messageObj.version}
Chain ID: ${messageObj.chainId}
Nonce: ${messageObj.nonce}
Issued At: ${messageObj.issuedAt?.toISOString()}
Expiration Time: ${messageObj.expirationTime?.toISOString()}
Not Before: ${messageObj.notBefore?.toISOString()}
Request ID: ${messageObj.requestId}
${messageObj.resources?.reduce((acc, cur) => `${acc}\n- ${cur}`, 'Resources:')}`;
      const signature = await signer.signMessage({
        message,
      });

      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          message,
          signature,
        })
        .expect(401)
        .expect({
          statusCode: 401,
          message: 'Invalid message',
          error: 'Unauthorized',
        });
      await expect(cacheService.hGet(cacheDir)).resolves.toBe(nonce);
    });

    it('should return a 401 if message is yet issued and not clear the nonce', async () => {
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const nonceResponse = await request(app.getHttpServer()).get(
        '/v1/auth/nonce',
      );
      const nonce: string = nonceResponse.body.nonce;
      const cacheDir = new CacheDir(`auth_nonce_${nonce}`, '');
      const issuedAt = faker.date.future();
      const expirationTime = new Date(
        issuedAt.getTime() + maxValidityPeriodInMs,
      );
      const message = createSiweMessage(
        siweMessageBuilder()
          .with('address', signer.address)
          .with('nonce', nonce)
          .with('issuedAt', issuedAt)
          .with('expirationTime', expirationTime)
          .build(),
      );
      const signature = await signer.signMessage({
        message,
      });

      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          message,
          signature,
        })
        .expect(401)
        .expect({
          statusCode: 401,
          message: 'Invalid message',
          error: 'Unauthorized',
        });
      await expect(cacheService.hGet(cacheDir)).resolves.toBe(nonce);
    });

    it('should return a 401 if message has expired and not clear the nonce', async () => {
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const nonceResponse = await request(app.getHttpServer()).get(
        '/v1/auth/nonce',
      );
      const nonce: string = nonceResponse.body.nonce;
      const cacheDir = new CacheDir(`auth_nonce_${nonce}`, '');
      const issuedAt = new Date();
      const expirationTime = faker.date.past();
      const message = createSiweMessage(
        siweMessageBuilder()
          .with('address', signer.address)
          .with('nonce', nonce)
          .with('issuedAt', issuedAt)
          .with('expirationTime', expirationTime)
          .build(),
      );
      const signature = await signer.signMessage({
        message,
      });

      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          message,
          signature,
        })
        .expect(401)
        .expect({
          statusCode: 401,
          message: 'Invalid message',
          error: 'Unauthorized',
        });
      await expect(cacheService.hGet(cacheDir)).resolves.toBe(nonce);
    });

    it('should return a 401 if message is not yet valid and not clear the nonce', async () => {
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const nonceResponse = await request(app.getHttpServer()).get(
        '/v1/auth/nonce',
      );
      const nonce: string = nonceResponse.body.nonce;
      const cacheDir = new CacheDir(`auth_nonce_${nonce}`, '');
      const issuedAt = new Date();
      const notBefore = faker.date.future();
      const expirationTime = new Date(
        faker.date.future().getTime() + maxValidityPeriodInMs,
      );
      const message = createSiweMessage(
        siweMessageBuilder()
          .with('address', signer.address)
          .with('nonce', nonce)
          .with('issuedAt', issuedAt)
          .with('expirationTime', expirationTime)
          .with('notBefore', notBefore)
          .build(),
      );
      const signature = await signer.signMessage({
        message,
      });

      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          message,
          signature,
        })
        .expect(401)
        .expect({
          statusCode: 401,
          message: 'Invalid message',
          error: 'Unauthorized',
        });
      await expect(cacheService.hGet(cacheDir)).resolves.toBe(nonce);
    });

    it('should return a 401 if message is invalid and not clear the nonce', async () => {
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const nonceResponse = await request(app.getHttpServer()).get(
        '/v1/auth/nonce',
      );
      const nonce: string = nonceResponse.body.nonce;
      const cacheDir = new CacheDir(`auth_nonce_${nonce}`, '');
      const message = faker.string.hexadecimal();
      const signature = await signer.signMessage({
        message,
      });

      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          message,
          signature,
        })
        .expect(401)
        .expect({
          statusCode: 401,
          message: 'Invalid message',
          error: 'Unauthorized',
        });
      await expect(cacheService.hGet(cacheDir)).resolves.toBe(nonce);
    });

    it('should return a 401 if nonce is not cached', async () => {
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const nonce = generateSiweNonce();
      const expirationTime = new Date(Date.now() + maxValidityPeriodInMs);
      const message = createSiweMessage(
        siweMessageBuilder()
          .with('address', signer.address)
          .with('nonce', nonce)
          .with('expirationTime', expirationTime)
          .build(),
      );
      const signature = await signer.signMessage({
        message,
      });

      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          message,
          signature,
        })
        .expect(401)
        .expect({
          statusCode: 401,
          message: 'Invalid nonce',
          error: 'Unauthorized',
        });
    });

    it('should return a 401 if the signature is invalid and clear the nonce', async () => {
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const nonceResponse = await request(app.getHttpServer()).get(
        '/v1/auth/nonce',
      );
      const nonce: string = nonceResponse.body.nonce;
      const cacheDir = new CacheDir(`auth_nonce_${nonce}`, '');
      const expirationTime = new Date(Date.now() + maxValidityPeriodInMs);
      const message = createSiweMessage(
        siweMessageBuilder()
          .with('address', signer.address)
          .with('nonce', nonce)
          .with('expirationTime', expirationTime)
          .build(),
      );
      const signature = await signer.signMessage({
        message: faker.lorem.sentence(),
      });

      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(201);

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          message,
          signature,
        })
        .expect(401)
        .expect({
          statusCode: 401,
          message: 'Invalid signature',
          error: 'Unauthorized',
        });
      await expect(cacheService.hGet(cacheDir)).resolves.toBeNull();
    });

    it('should return a 409 if the wallet already exists', async () => {
      const owner = privateKeyToAccount(generatePrivateKey());
      const newWallet = privateKeyToAccount(generatePrivateKey());
      const accessToken = await createWalletUserSession(
        app,
        jwtService,
        owner.address,
      );
      await createWalletUserSession(app, jwtService, newWallet.address);

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .set(
          await approve(accessToken, owner, {
            action: AccountAuthorizationAction.LinkWallet,
            walletAddress: newWallet.address,
          }),
        )
        .send(await getWalletProof(newWallet))
        .expect(409)
        .expect(({ body }) =>
          expect(body.message).toBe(
            `A wallet with the same address already exists. Wallet=${newWallet.address}`,
          ),
        );
    });

    it('should return a 404 if the authenticated signer is no longer linked to the account', async () => {
      const owner = privateKeyToAccount(generatePrivateKey());
      const newWallet = privateKeyToAccount(generatePrivateKey());
      await createWalletUserSession(app, jwtService, owner.address);
      const accessToken = jwtService.sign(
        siweAuthPayloadDtoBuilder()
          .with('signer_address', owner.address)
          .build(),
      );

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .set(
          await approve(accessToken, owner, {
            action: AccountAuthorizationAction.LinkWallet,
            walletAddress: newWallet.address,
          }),
        )
        .send(await getWalletProof(newWallet))
        .expect(404)
        .expect(({ body }) => expect(body.message).toBe('User not found.'));
    });
  });

  describe('DELETE /v1/users/wallet/:walletAddress', () => {
    it('should delete the approved wallet from the account', async () => {
      const owner = privateKeyToAccount(generatePrivateKey());
      const linkedWallet = privateKeyToAccount(generatePrivateKey());
      const accessToken = await createWalletUserSession(
        app,
        jwtService,
        owner.address,
      );
      const cookie = [`access_token=${accessToken}`];

      await request(app.getHttpServer())
        .post('/v1/users/wallet/add')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', cookie)
        .set(
          await approve(accessToken, owner, {
            action: AccountAuthorizationAction.LinkWallet,
            walletAddress: linkedWallet.address,
          }),
        )
        .send(await getWalletProof(linkedWallet))
        .expect(201);

      await request(app.getHttpServer())
        .delete(`/v1/users/wallet/${linkedWallet.address}`)
        .set('Origin', accountMutationOrigin)
        .set('Cookie', cookie)
        .set(
          await approve(accessToken, owner, {
            action: AccountAuthorizationAction.RemoveWallet,
            walletAddress: linkedWallet.address,
          }),
        )
        .expect(200)
        .expect({});

      await request(app.getHttpServer())
        .get('/v1/users')
        .set('Cookie', cookie)
        .expect(200)
        .expect(({ body }) =>
          expect(body.wallets).toEqual([
            { id: expect.any(Number), address: owner.address },
          ]),
        );
    });

    it('should require a single-use approval for the wallet being removed', async () => {
      const owner = privateKeyToAccount(generatePrivateKey());
      const linkedWallet = privateKeyToAccount(generatePrivateKey());
      const otherWallet = privateKeyToAccount(generatePrivateKey());
      const accessToken = await createWalletUserSession(
        app,
        jwtService,
        owner.address,
      );
      const cookie = [`access_token=${accessToken}`];
      for (const wallet of [linkedWallet, otherWallet]) {
        await request(app.getHttpServer())
          .post('/v1/users/wallet/add')
          .set('Origin', accountMutationOrigin)
          .set('Cookie', cookie)
          .set(
            await approve(accessToken, owner, {
              action: AccountAuthorizationAction.LinkWallet,
              walletAddress: wallet.address,
            }),
          )
          .send(await getWalletProof(wallet))
          .expect(201);
      }
      const removeLinkedWallet = () =>
        request(app.getHttpServer())
          .delete(`/v1/users/wallet/${linkedWallet.address}`)
          .set('Origin', accountMutationOrigin)
          .set('Cookie', cookie);
      const approval = await approve(accessToken, owner, {
        action: AccountAuthorizationAction.RemoveWallet,
        walletAddress: linkedWallet.address,
      });

      await removeLinkedWallet()
        .expect(403)
        .expect(({ body }) =>
          expect(body.message).toBe('account_authorization_required'),
        );
      await request(app.getHttpServer())
        .delete(`/v1/users/wallet/${otherWallet.address}`)
        .set('Origin', accountMutationOrigin)
        .set('Cookie', cookie)
        .set(approval)
        .expect(403)
        .expect(({ body }) =>
          expect(body.message).toBe('account_authorization_required'),
        );
      await removeLinkedWallet()
        .set('Origin', faker.internet.url({ appendSlash: false }))
        .set(approval)
        .expect(403)
        .expect(({ body }) => expect(body.message).toBe('untrusted_origin'));
      await removeLinkedWallet().set(approval).expect(200);
      await removeLinkedWallet()
        .set(approval)
        .expect(403)
        .expect(({ body }) =>
          expect(body.message).toBe('account_authorization_required'),
        );
    });

    // Note: we could extensively test JWT validity but it is covered in the AuthGuard tests
    it('should return a 403 if not authenticated', async () => {
      const walletAddress = getAddress(faker.finance.ethereumAddress());

      await request(app.getHttpServer())
        .delete(`/v1/users/wallet/${walletAddress}`)
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('should return a 403 is the AuthPayload is empty', async () => {
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', undefined as unknown as Address)
        .build();
      const accessToken = jwtService.sign(authPayloadDto);

      await request(app.getHttpServer())
        .delete(`/v1/users/wallet/${walletAddress}`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('should return a 409 if it is the authenticated one', async () => {
      const owner = privateKeyToAccount(generatePrivateKey());
      const accessToken = await createWalletUserSession(
        app,
        jwtService,
        owner.address,
      );
      await request(app.getHttpServer())
        .delete(`/v1/users/wallet/${owner.address}`)
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`])
        .set(
          await approve(accessToken, owner, {
            action: AccountAuthorizationAction.RemoveWallet,
            walletAddress: owner.address,
          }),
        )
        .expect(409)
        .expect(({ body }) =>
          expect(body.message).toBe('Cannot remove the current wallet'),
        );
    });
  });
});
