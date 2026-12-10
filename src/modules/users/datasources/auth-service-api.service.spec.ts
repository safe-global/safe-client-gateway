// SPDX-License-Identifier: FSL-1.1-MIT
import { sign as cryptoSign, generateKeyPairSync } from 'node:crypto';
import {
  KMSClient,
  SignCommand,
  type SignCommandInput,
  type SignCommandOutput,
} from '@aws-sdk/client-kms';
import { faker } from '@faker-js/faker';
import { mockClient } from 'aws-sdk-client-mock';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { JWT_ES_ALGORITHM } from '#/datasources/jwt/jwt.constants';
import { jwtClientFactory } from '#/datasources/jwt/jwt.module';
import {
  NetworkRequestError,
  NetworkResponseError,
} from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { AuthServiceApi } from '#/modules/users/datasources/auth-service-api.service';
import { provisionedUserResponseBuilder } from '#/modules/users/domain/entities/__tests__/provisioned-user.builder';
import type { ProvisionIdentity } from '#/modules/users/domain/entities/provisioned-user.entity';
import { rawify } from '#/validation/entities/raw.entity';

const kmsMock = mockClient(KMSClient);

const mockNetworkService = vi.mocked({
  post: vi.fn(),
} as MockedObject<INetworkService>);

const mockLoggingService = vi.mocked({
  error: vi.fn(),
} as MockedObject<ILoggingService>);

const SERVICE_UNAVAILABLE = new DataSourceError('Service unavailable', 503);

describe('AuthServiceApi', () => {
  let target: AuthServiceApi;
  let baseUri: string;
  let keyId: string;
  let publicKey: string;
  let privateKey: string;
  let response: { userId: string };
  // The token of each request, in the order they were sent
  let sentTokens: Array<string>;
  let kmsSign: (input: SignCommandInput) => SignCommandOutput;

  function createTarget(
    config: { baseUri?: string; keyId?: string; privateKey?: string } = {
      baseUri,
      keyId,
    },
  ): AuthServiceApi {
    const configurationService = new FakeConfigurationService();
    if (config.baseUri) {
      configurationService.set('authService.baseUri', config.baseUri);
    }
    configurationService.set(
      'authService.provision.kms.connectionTimeoutMs',
      faker.number.int({ min: 1, max: 2_000 }),
    );
    configurationService.set(
      'authService.provision.kms.requestTimeoutMs',
      faker.number.int({ min: 1, max: 5_000 }),
    );
    if (config.keyId) {
      configurationService.set('authService.provision.kms.keyId', config.keyId);
    }
    if (config.privateKey) {
      configurationService.set(
        'authService.provision.privateKey',
        config.privateKey,
      );
    }
    return new AuthServiceApi(
      configurationService,
      mockNetworkService,
      mockLoggingService,
    );
  }

  function emailIdentity(): ProvisionIdentity {
    return { email: faker.internet.email() };
  }

  beforeEach(() => {
    vi.resetAllMocks();
    kmsMock.reset();

    baseUri = faker.internet.url({ appendSlash: false });
    keyId = faker.string.uuid();
    const keyPair = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    publicKey = keyPair.publicKey;
    privateKey = keyPair.privateKey;
    // Answers like KMS Sign (RAW + ECDSA_SHA_256): a DER-encoded signature.
    kmsSign = ({ Message }: SignCommandInput): SignCommandOutput => {
      if (!Message) {
        throw new Error('The sign request has no message');
      }
      return {
        Signature: cryptoSign('sha256', Message, {
          key: keyPair.privateKey,
          dsaEncoding: 'der',
        }),
        $metadata: {},
      };
    };
    kmsMock.on(SignCommand).callsFake(kmsSign);
    response = provisionedUserResponseBuilder().build();
    sentTokens = [];
    mockNetworkService.post.mockImplementation(({ networkRequest }) => {
      sentTokens.push(
        networkRequest?.headers?.Authorization.replace('Bearer ', '') ?? '',
      );
      return Promise.resolve({ data: rawify(response), status: 200 });
    });

    target = createTarget();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('cannot be built without the base URI', () => {
    expect(() => createTarget({ keyId })).toThrow(
      'No value set for key authService.baseUri',
    );
  });

  describe('request', () => {
    it.each<[string, () => ProvisionIdentity]>([
      ['an Auth0 sub', () => ({ auth0Sub: `auth0|${faker.string.nanoid()}` })],
      [
        'a wallet address',
        () => ({ address: getAddress(faker.finance.ethereumAddress()) }),
      ],
      ['an invite email', emailIdentity],
    ])('provisions %s', async (_name, createIdentity) => {
      const identity = createIdentity();
      const actual = await target.provisionUser(identity);

      expect(actual).toStrictEqual(rawify(response));
      expect(mockNetworkService.post).toHaveBeenCalledExactlyOnceWith({
        url: `${baseUri}/api/v1/internal/users/provision`,
        data: identity,
        networkRequest: {
          headers: { Authorization: `Bearer ${sentTokens[0]}` },
        },
      });
    });
  });

  describe('token', () => {
    it('signs with the configured KMS key', async () => {
      await target.provisionUser(emailIdentity());

      expect(
        kmsMock.commandCalls(SignCommand, {
          KeyId: keyId,
          MessageType: 'RAW',
          SigningAlgorithm: 'ECDSA_SHA_256',
        }),
      ).toHaveLength(1);
    });

    it('satisfies the rules of the provision endpoint', async () => {
      vi.useFakeTimers({ now: faker.date.recent() });
      const now = Math.floor(Date.now() / 1_000);

      await target.provisionUser(emailIdentity());

      // ES256, issuer and audience, as safe-auth-service checks them
      const claims = jwtClientFactory().verify(sentTokens[0], {
        secretOrPrivateKey: publicKey,
        algorithms: [JWT_ES_ALGORITHM],
        issuer: 'safe-client-gateway',
        audience: 'safe-auth-service:provision',
      });
      expect(claims).toStrictEqual({
        iss: 'safe-client-gateway',
        aud: 'safe-auth-service:provision',
        iat: now,
        exp: now + 300,
        jti: expect.any(String),
      });
    });

    it('signs with a local private key where there is no KMS key', async () => {
      const target = createTarget({ baseUri, privateKey });

      await target.provisionUser(emailIdentity());

      expect(kmsMock.commandCalls(SignCommand)).toHaveLength(0);
      expect(() =>
        jwtClientFactory().verify(sentTokens[0], {
          secretOrPrivateKey: publicKey,
          algorithms: [JWT_ES_ALGORITHM],
          issuer: 'safe-client-gateway',
          audience: 'safe-auth-service:provision',
        }),
      ).not.toThrow();
    });

    it('prefers the KMS key to a local private key', async () => {
      const target = createTarget({ baseUri, keyId, privateKey });

      await target.provisionUser(emailIdentity());

      expect(kmsMock.commandCalls(SignCommand)).toHaveLength(1);
    });

    it('reuses the token until it is close to its expiry', async () => {
      vi.useFakeTimers({ now: faker.date.recent() });

      await target.provisionUser(emailIdentity());
      vi.advanceTimersByTime(239_000);
      await target.provisionUser(emailIdentity());

      expect(sentTokens[1]).toBe(sentTokens[0]);
      expect(kmsMock.commandCalls(SignCommand)).toHaveLength(1);
    });

    it('signs a new token in the last minute of the current one', async () => {
      vi.useFakeTimers({ now: faker.date.recent() });

      await target.provisionUser(emailIdentity());
      vi.advanceTimersByTime(240_000);
      await target.provisionUser(emailIdentity());

      expect(sentTokens[1]).not.toBe(sentTokens[0]);
      expect(kmsMock.commandCalls(SignCommand)).toHaveLength(2);
    });

    it('signs once for concurrent calls', async () => {
      await Promise.all([
        target.provisionUser(emailIdentity()),
        target.provisionUser(emailIdentity()),
      ]);

      expect(sentTokens[1]).toBe(sentTokens[0]);
      expect(kmsMock.commandCalls(SignCommand)).toHaveLength(1);
    });

    it('does not keep a failed signing', async () => {
      const kmsError = new Error(faker.lorem.sentence());
      kmsError.name = 'KMSInternalException';
      kmsMock.on(SignCommand).rejectsOnce(kmsError).callsFake(kmsSign);

      await expect(target.provisionUser(emailIdentity())).rejects.toThrow(
        SERVICE_UNAVAILABLE,
      );
      await expect(
        target.provisionUser(emailIdentity()),
      ).resolves.toBeDefined();

      expect(mockNetworkService.post).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.error).toHaveBeenCalledExactlyOnceWith(
        'Failed to sign the safe-auth-service provision token: KMSInternalException',
      );
    });
  });

  describe('errors', () => {
    it.each([401, 404, 422, 500])(
      'answers 503 to an upstream %i, without what the upstream says',
      async (status) => {
        const identity = emailIdentity();
        const url = new URL(`${baseUri}/api/v1/internal/users/provision`);
        mockNetworkService.post.mockRejectedValue(
          new NetworkResponseError(url, { status } as Response, {
            message: `${faker.lorem.words()} ${Object.values(identity)[0]}`,
          }),
        );

        await expect(target.provisionUser(identity)).rejects.toThrow(
          SERVICE_UNAVAILABLE,
        );
        expect(mockLoggingService.error).toHaveBeenCalledExactlyOnceWith(
          `safe-auth-service refused the provision request: ${status}`,
        );
      },
    );

    it('answers 503 where no signing key is configured', async () => {
      const target = createTarget({ baseUri });

      await expect(target.provisionUser(emailIdentity())).rejects.toThrow(
        SERVICE_UNAVAILABLE,
      );
      expect(mockNetworkService.post).not.toHaveBeenCalled();
      expect(kmsMock.commandCalls(SignCommand)).toHaveLength(0);
      expect(mockLoggingService.error).toHaveBeenCalledExactlyOnceWith(
        'Failed to sign the safe-auth-service provision token: SigningKeyNotConfiguredError',
      );
    });

    it('answers 503 when safe-auth-service does not respond', async () => {
      mockNetworkService.post.mockRejectedValue(
        new NetworkRequestError(new URL(baseUri)),
      );

      await expect(target.provisionUser(emailIdentity())).rejects.toThrow(
        SERVICE_UNAVAILABLE,
      );
      expect(mockLoggingService.error).toHaveBeenCalledExactlyOnceWith(
        'safe-auth-service did not answer the provision request',
      );
    });
  });
});
