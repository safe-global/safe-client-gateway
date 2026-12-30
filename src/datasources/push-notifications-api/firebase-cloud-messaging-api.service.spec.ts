// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import type { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { firebaseNotificationBuilder } from '#/datasources/push-notifications-api/__tests__/firebase-notification.builder';
import { UnregisteredTokenError } from '#/datasources/push-notifications-api/entities/unregistered-token.error';
import { FirebaseCloudMessagingApiService } from '#/datasources/push-notifications-api/firebase-cloud-messaging-api.service';
import { rawify } from '#/validation/entities/raw.entity';

const mockNetworkService = vi.mocked({
  get: vi.fn(),
  post: vi.fn(),
} as MockedObject<INetworkService>);

const mockJwtService = vi.mocked({
  sign: vi.fn(),
} as MockedObject<IJwtService>);

describe('FirebaseCloudMessagingApiService', () => {
  let target: FirebaseCloudMessagingApiService;
  let fakeCacheService: FakeCacheService;

  let pushNotificationsBaseUri: string;
  let pushNotificationsProject: string;
  let pushNotificationsServiceAccountClientEmail: string;
  let pushNotificationsServiceAccountPrivateKey: string;
  let oauth2TokenTtlBufferInSeconds: number;

  beforeEach(() => {
    vi.resetAllMocks();

    pushNotificationsBaseUri = faker.internet.url({ appendSlash: false });
    pushNotificationsProject = faker.word.noun();
    pushNotificationsServiceAccountClientEmail = faker.internet.email();
    pushNotificationsServiceAccountPrivateKey = faker.string.alphanumeric();
    oauth2TokenTtlBufferInSeconds = faker.number.int({ min: 30, max: 100 });

    const fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set(
      'pushNotifications.baseUri',
      pushNotificationsBaseUri,
    );
    fakeConfigurationService.set(
      'pushNotifications.project',
      pushNotificationsProject,
    );
    fakeConfigurationService.set(
      'pushNotifications.serviceAccount.clientEmail',
      pushNotificationsServiceAccountClientEmail,
    );
    fakeConfigurationService.set(
      'pushNotifications.serviceAccount.privateKey',
      pushNotificationsServiceAccountPrivateKey,
    );
    fakeConfigurationService.set(
      'pushNotifications.oauth2TokenTtlBufferInSeconds',
      oauth2TokenTtlBufferInSeconds,
    );

    fakeCacheService = new FakeCacheService();
    target = new FirebaseCloudMessagingApiService(
      mockNetworkService,
      fakeConfigurationService,
      fakeCacheService,
      mockJwtService,
    );
  });

  it('it should get an OAuth2 token if not cached, cache it and enqueue a notification', async () => {
    const oauth2AssertionJwt = faker.string.alphanumeric();
    const oauth2Token = faker.string.alphanumeric();
    const oauth2TokenExpiresIn = faker.number.int();
    const fcmToken = faker.string.alphanumeric();
    const notification = firebaseNotificationBuilder().build();
    mockJwtService.sign.mockReturnValue(oauth2AssertionJwt);
    mockNetworkService.post.mockResolvedValueOnce({
      status: 200,
      data: rawify({
        access_token: oauth2Token,
        expires_in: oauth2TokenExpiresIn,
        token_type: 'Bearer',
      }),
    });

    await expect(
      target.enqueueNotification(fcmToken, notification),
    ).resolves.toBeUndefined();

    expect(mockNetworkService.post).toHaveBeenCalledTimes(2);
    // Get OAuth2 token
    expect(mockNetworkService.post).toHaveBeenNthCalledWith(1, {
      url: 'https://oauth2.googleapis.com/token',
      data: {
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: oauth2AssertionJwt,
      },
    });
    // Send notification
    expect(mockNetworkService.post).toHaveBeenNthCalledWith(2, {
      url: `${pushNotificationsBaseUri}/${pushNotificationsProject}/messages:send`,
      data: {
        message: {
          token: fcmToken,
          ...notification,
          apns: {
            payload: {
              aps: {
                alert: {
                  title: notification.notification?.title,
                  body: notification.notification?.body,
                },
                'mutable-content': 1,
              },
            },
          },
          android: {
            priority: 'high',
          },
        },
      },
      networkRequest: {
        headers: {
          Authorization: `Bearer ${oauth2Token}`,
        },
      },
    });
    // Cached OAuth2 token
    expect(fakeCacheService.keyCount()).toBe(1);
    await expect(
      fakeCacheService.hGet(new CacheDir('firebase_oauth2_token', '')),
    ).resolves.toBe(oauth2Token);
  });

  it('should use an OAuth2 token from cache if available', async () => {
    const oauth2Token = faker.string.alphanumeric();
    const oauth2TokenExpiresIn = faker.number.int();
    await fakeCacheService.hSet(
      new CacheDir('firebase_oauth2_token', ''),
      oauth2Token,
      oauth2TokenExpiresIn,
    );
    const fcmToken = faker.string.alphanumeric();
    const notification = firebaseNotificationBuilder().build();

    await expect(
      target.enqueueNotification(fcmToken, notification),
    ).resolves.toBeUndefined();

    expect(mockNetworkService.post).toHaveBeenCalledTimes(1);
    // Send notification
    expect(mockNetworkService.post).toHaveBeenNthCalledWith(1, {
      url: `${pushNotificationsBaseUri}/${pushNotificationsProject}/messages:send`,
      data: {
        message: {
          token: fcmToken,
          ...notification,
          apns: {
            payload: {
              aps: {
                alert: {
                  title: notification.notification?.title,
                  body: notification.notification?.body,
                },
                'mutable-content': 1,
              },
            },
          },
          android: {
            priority: 'high',
          },
        },
      },
      networkRequest: {
        headers: {
          Authorization: `Bearer ${oauth2Token}`,
        },
      },
    });
  });

  it('Should throw an error if the network request fails', async () => {
    const oauth2AssertionJwt = faker.string.alphanumeric();
    const oauth2Token = faker.string.alphanumeric();
    const oauth2TokenExpiresIn = faker.number.int();
    await fakeCacheService.hSet(
      new CacheDir('firebase_oauth2_token', ''),
      oauth2Token,
      oauth2TokenExpiresIn,
    );
    const fcmToken = faker.string.alphanumeric();
    const notification = firebaseNotificationBuilder().build();
    const errorMessage = 'A Firebase error occurred';
    mockJwtService.sign.mockReturnValue(oauth2AssertionJwt);
    mockNetworkService.post.mockRejectedValueOnce(
      new NetworkResponseError(
        new URL(
          `${pushNotificationsBaseUri}/${pushNotificationsProject}/messages:send`,
        ),
        {
          status: 500,
        } as Response,
        { error_description: errorMessage },
      ),
    );

    await expect(
      target.enqueueNotification(fcmToken, notification),
    ).rejects.toThrow(errorMessage);
  });

  describe('if Firebase answers 404', () => {
    async function enqueueWithNotFound(details?: unknown): Promise<unknown> {
      await fakeCacheService.hSet(
        new CacheDir('firebase_oauth2_token', ''),
        faker.string.alphanumeric(),
        faker.number.int(),
      );
      mockNetworkService.post.mockRejectedValueOnce(
        new NetworkResponseError(
          new URL(pushNotificationsBaseUri),
          { status: 404 } as Response,
          {
            error: {
              code: 404,
              message: 'Requested entity was not found.',
              status: 'NOT_FOUND',
              details,
            },
          },
        ),
      );
      return target
        .enqueueNotification(
          faker.string.alphanumeric(),
          firebaseNotificationBuilder().build(),
        )
        .catch((error: unknown) => error);
    }

    it('Should throw an UnregisteredTokenError if the token is unregistered', async () => {
      const error = await enqueueWithNotFound([
        { '@type': 'type.googleapis.com/google.rpc.ErrorInfo' },
        {
          '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
          errorCode: 'UNREGISTERED',
        },
      ]);

      expect(error).toBeInstanceOf(UnregisteredTokenError);
    });

    // As for a wrong project, where every device would be deleted
    it.each([
      ['no details', undefined],
      ['details that are not a list', { errorCode: 'UNREGISTERED' }],
      ['another error code', [{ errorCode: 'SENDER_ID_MISMATCH' }]],
      ['an empty detail', [null]],
    ])('Should throw a plain error for %s', async (_, details) => {
      const error = await enqueueWithNotFound(details);

      expect(error).not.toBeInstanceOf(UnregisteredTokenError);
      expect(error).toEqual(new Error('Requested entity was not found.'));
    });
  });

  it('Should throw an error if JWT generation fails', async () => {
    const fcmToken = faker.string.alphanumeric();
    const notification = firebaseNotificationBuilder().build();
    const errorMessage = 'JWT error';
    mockJwtService.sign.mockImplementationOnce(() => {
      throw new Error(errorMessage);
    });

    await expect(
      target.enqueueNotification(fcmToken, notification),
    ).rejects.toThrow(errorMessage);
  });
});
