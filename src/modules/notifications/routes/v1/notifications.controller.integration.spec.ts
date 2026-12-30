// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import { type INestApplication, NotFoundException } from '@nestjs/common';
import request from 'supertest';
import {
  type Address,
  getAddress,
  keccak256,
  numberToHex,
  toBytes,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { MockedObject } from 'vitest';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { NetworkService } from '#/datasources/network/network.service.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { DeviceType } from '#/modules/notifications/domain/v1/entities/device.entity';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { createV2RegisterDtoBuilder } from '#/modules/notifications/routes/v1/entities/__tests__/create-registration-v2.dto.builder';
import { registerDeviceDtoBuilder } from '#/modules/notifications/routes/v1/entities/__tests__/register-device.dto.builder';
import { safeRegistrationBuilder } from '#/modules/notifications/routes/v1/entities/__tests__/safe-registration.builder';
import type { RegisterDeviceDto } from '#/modules/notifications/routes/v1/entities/register-device.dto.entity';
import { NotificationsModuleV2 } from '#/modules/notifications/routes/v2/notifications.module';
import { NotificationsServiceV2 } from '#/modules/notifications/routes/v2/notifications.service';
import { TestNotificationsModuleV2 } from '#/modules/notifications/routes/v2/test.notifications.module';
import { rawify } from '#/validation/entities/raw.entity';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

describe('Notifications Controller', () => {
  let app: INestApplication<Server>;
  let safeConfigUrl: string;
  let networkService: MockedObject<INetworkService>;
  let notificationServiceV2: MockedObject<NotificationsServiceV2>;
  const REGISTRATION_TIMESTAMP_EXPIRY_MINUTES = 5;
  const REGISTRATION_TIMESTAMP_EXPIRY =
    REGISTRATION_TIMESTAMP_EXPIRY_MINUTES * 60;

  beforeEach(async () => {
    vi.resetAllMocks();

    const moduleFixture = await createTestModule({
      config: configuration,
      modules: [
        {
          originalModule: NotificationsRepositoryV2Module,
          testModule: TestNotificationsRepositoryV2Module,
        },
        {
          originalModule: NotificationsModuleV2,
          testModule: TestNotificationsModuleV2,
        },
      ],
    });

    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    notificationServiceV2 = moduleFixture.get(NotificationsServiceV2);
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    networkService = moduleFixture.get(NetworkService);

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterEach(async () => {
    await app?.close();
  });

  const buildInputDto = async (
    safeRegistrationsLength = 4,
  ): Promise<RegisterDeviceDto> => {
    const uuid = fakeUuid();
    const cloudMessagingToken = fakeUuid();
    const currentTimestampInSeconds = Math.floor(Date.now() / 1000);

    const safeRegistrations = await Promise.all(
      faker.helpers.multiple(
        async () => {
          const safeRegistration = await safeRegistrationBuilder({
            signaturePrefix: 'gnosis-safe',
            uuid,
            cloudMessagingToken,
            timestamp: currentTimestampInSeconds,
          });
          return safeRegistration
            .with('chainId', faker.number.int({ min: 1, max: 100 }).toString())
            .build();
        },
        { count: safeRegistrationsLength },
      ),
    );

    return (
      await registerDeviceDtoBuilder({
        uuid,
        cloudMessagingToken,
        timestamp: currentTimestampInSeconds,
      })
    )
      .with('safeRegistrations', safeRegistrations)
      .build();
  };

  const rejectForUrl = (url: string): Promise<never> =>
    Promise.reject(`No matching rule for url: ${url}`);

  describe('POST /register/notifications', () => {
    it.each([5, 20])(
      'Success for a subscription with %i safe registrations',
      async (safeRegistrationLength: number) => {
        const registerDeviceDto = await buildInputDto(safeRegistrationLength);
        const upsertSubscriptionsV2Dto =
          await createV2RegisterDtoBuilder(registerDeviceDto);

        networkService.get.mockImplementation(({ url }) =>
          url.includes(`${safeConfigUrl}/api/v1/chains/`)
            ? Promise.resolve({
                data: rawify(chainBuilder().build()),
                status: 200,
              })
            : rejectForUrl(url),
        );
        networkService.post.mockImplementation(({ url }) =>
          url.includes('/api/v1/notifications/devices/')
            ? Promise.resolve({ data: rawify({}), status: 200 })
            : rejectForUrl(url),
        );

        await request(app.getHttpServer())
          .post('/v1/register/notifications')
          .send(registerDeviceDto)
          .expect(200)
          .expect({});

        // @TODO Remove NotificationModuleV2 after all clients have migrated and compatibility is no longer needed.
        // We call V2 as many times as we have a registration with at least one safe
        const safeRegistrationsWithSafe =
          registerDeviceDto.safeRegistrations.filter(
            (safeRegistration) => safeRegistration.safes.length > 0,
          );

        expect(notificationServiceV2.upsertSubscriptions).toHaveBeenCalledTimes(
          safeRegistrationsWithSafe.length,
        );

        for (const [
          index,
          upsertSubscriptionsV2,
        ] of upsertSubscriptionsV2Dto.entries()) {
          const nthCall = index + 1; // Convert zero-based index to a one-based call number
          expect(
            notificationServiceV2.upsertSubscriptions,
          ).toHaveBeenNthCalledWith(nthCall, upsertSubscriptionsV2);
        }
      },
    );

    it(`Should throw if the timestamp in request is older than ${REGISTRATION_TIMESTAMP_EXPIRY_MINUTES} minutes ago`, async () => {
      const registerDeviceDto = await buildInputDto();
      const expiryThresholdSeconds = REGISTRATION_TIMESTAMP_EXPIRY + 60;
      const expiredDateTime =
        Number.parseInt(registerDeviceDto.timestamp as string, 10) -
        expiryThresholdSeconds;
      const expiredTimestampInSeconds = Math.floor(expiredDateTime);
      registerDeviceDto.timestamp = expiredTimestampInSeconds.toString();
      networkService.get.mockImplementation(({ url }) =>
        url.includes(`${safeConfigUrl}/api/v1/chains/`)
          ? Promise.resolve({
              data: rawify(chainBuilder().build()),
              status: 200,
            })
          : rejectForUrl(url),
      );
      networkService.post.mockImplementation(({ url }) =>
        url.includes('/api/v1/notifications/devices/')
          ? Promise.resolve({ data: rawify({}), status: 200 })
          : rejectForUrl(url),
      );

      await request(app.getHttpServer())
        .post('/v1/register/notifications')
        .send(registerDeviceDto)
        .expect(400)
        .expect({
          message: 'The signature is expired!',
          error: 'Bad Request',
          statusCode: 400,
        });

      expect(notificationServiceV2.upsertSubscriptions).not.toHaveBeenCalled();
    });

    it(`Should throw if the timestamp is more than ${REGISTRATION_TIMESTAMP_EXPIRY_MINUTES} minutes in the future`, async () => {
      const registerDeviceDto = await buildInputDto();
      const expiryThresholdSeconds = REGISTRATION_TIMESTAMP_EXPIRY + 60;
      const expiryDateTime =
        Number.parseInt(registerDeviceDto.timestamp as string, 10) +
        expiryThresholdSeconds;
      const expiredTimestampInSeconds = Math.floor(expiryDateTime);
      registerDeviceDto.timestamp = expiredTimestampInSeconds.toString();
      networkService.get.mockImplementation(({ url }) =>
        url.includes(`${safeConfigUrl}/api/v1/chains/`)
          ? Promise.resolve({
              data: rawify(chainBuilder().build()),
              status: 200,
            })
          : rejectForUrl(url),
      );
      networkService.post.mockImplementation(({ url }) =>
        url.includes('/api/v1/notifications/devices/')
          ? Promise.resolve({ data: rawify({}), status: 200 })
          : rejectForUrl(url),
      );

      await request(app.getHttpServer())
        .post('/v1/register/notifications')
        .send(registerDeviceDto)
        .expect(400)
        .expect({
          message: 'The signature is expired!',
          error: 'Bad Request',
          statusCode: 400,
        });

      expect(notificationServiceV2.upsertSubscriptions).not.toHaveBeenCalled();
    });

    it(`Should pass if the timestamp in within then last ${REGISTRATION_TIMESTAMP_EXPIRY_MINUTES} minutes`, async () => {
      const registerDeviceDto = await buildInputDto();
      const expiredDateTime =
        Number.parseInt(registerDeviceDto.timestamp as string, 10) * 1000;
      const expiredTimestampInSeconds = Math.floor(expiredDateTime / 1000);
      registerDeviceDto.timestamp = expiredTimestampInSeconds.toString();
      networkService.get.mockImplementation(({ url }) =>
        url.includes(`${safeConfigUrl}/api/v1/chains/`)
          ? Promise.resolve({
              data: rawify(chainBuilder().build()),
              status: 200,
            })
          : rejectForUrl(url),
      );
      networkService.post.mockImplementation(({ url }) =>
        url.includes('/api/v1/notifications/devices/')
          ? Promise.resolve({ data: rawify({}), status: 200 })
          : rejectForUrl(url),
      );

      await request(app.getHttpServer())
        .post('/v1/register/notifications')
        .send(registerDeviceDto)
        .expect(200);

      // Registrations can have no safes, and those are not upserted
      const safeRegistrationsWithSafe =
        registerDeviceDto.safeRegistrations.filter(
          (safeRegistration) => safeRegistration.safes.length > 0,
        );
      expect(notificationServiceV2.upsertSubscriptions).toHaveBeenCalledTimes(
        safeRegistrationsWithSafe.length,
      );
    });

    const buildUnsignedInputDto = async (args: {
      deviceType: DeviceType;
      signatures: Array<string>;
    }): Promise<RegisterDeviceDto> => {
      const registerDeviceDto = await buildInputDto(1);
      registerDeviceDto.deviceType = args.deviceType;
      registerDeviceDto.safeRegistrations[0].safes = [
        getAddress(faker.finance.ethereumAddress()),
      ];
      registerDeviceDto.safeRegistrations[0].signatures = args.signatures;
      return registerDeviceDto;
    };

    it.each([[[]], [['']]])(
      'Should accept a registration without signatures (%j)',
      async (signatures) => {
        const registerDeviceDto = await buildUnsignedInputDto({
          deviceType: faker.helpers.enumValue(DeviceType),
          signatures,
        });

        await request(app.getHttpServer())
          .post('/v1/register/notifications')
          .send(registerDeviceDto)
          .expect(200);

        expect(notificationServiceV2.upsertSubscriptions).toHaveBeenCalledTimes(
          1,
        );
      },
    );

    it.each([DeviceType.Android, DeviceType.Ios])(
      'Should delete the previous owners of a %s device',
      async (deviceType) => {
        const registerDeviceDto = await buildUnsignedInputDto({
          deviceType,
          signatures: [],
        });

        await request(app.getHttpServer())
          .post('/v1/register/notifications')
          .send(registerDeviceDto)
          .expect(200);

        expect(notificationServiceV2.deleteDevice).toHaveBeenCalledTimes(1);
        expect(notificationServiceV2.deleteDevice).toHaveBeenCalledWith(
          registerDeviceDto.uuid,
        );
      },
    );

    it.each([DeviceType.Android, DeviceType.Ios])(
      'Should register a %s device that does not exist',
      async (deviceType) => {
        const registerDeviceDto = await buildUnsignedInputDto({
          deviceType,
          signatures: [],
        });
        notificationServiceV2.deleteDevice.mockRejectedValueOnce(
          new NotFoundException(),
        );

        await request(app.getHttpServer())
          .post('/v1/register/notifications')
          .send(registerDeviceDto)
          .expect(200);

        expect(notificationServiceV2.upsertSubscriptions).toHaveBeenCalledTimes(
          1,
        );
      },
    );

    it('Should not register a device if its previous owners cannot be deleted', async () => {
      const registerDeviceDto = await buildUnsignedInputDto({
        deviceType: DeviceType.Android,
        signatures: [],
      });
      notificationServiceV2.deleteDevice.mockRejectedValueOnce(new Error());

      await request(app.getHttpServer())
        .post('/v1/register/notifications')
        .send(registerDeviceDto)
        .expect(500);

      expect(notificationServiceV2.upsertSubscriptions).not.toHaveBeenCalled();
    });

    it('Should keep the previous owners of a WEB device', async () => {
      const registerDeviceDto = await buildUnsignedInputDto({
        deviceType: DeviceType.Web,
        signatures: [],
      });

      await request(app.getHttpServer())
        .post('/v1/register/notifications')
        .send(registerDeviceDto)
        .expect(200);

      expect(notificationServiceV2.deleteDevice).not.toHaveBeenCalled();
    });

    it.each([null, undefined])(
      'Should not delete a device when uuid is %s',
      async (uuid) => {
        const registerDeviceDto = await buildUnsignedInputDto({
          deviceType: faker.helpers.arrayElement([
            DeviceType.Android,
            DeviceType.Ios,
          ]),
          signatures: [],
        });
        registerDeviceDto.uuid = uuid;

        await request(app.getHttpServer())
          .post('/v1/register/notifications')
          .send(registerDeviceDto)
          .expect(200);

        expect(notificationServiceV2.deleteDevice).not.toHaveBeenCalled();
        expect(notificationServiceV2.upsertSubscriptions).toHaveBeenCalledTimes(
          1,
        );
      },
    );

    it('Should recover the signer over lowercase safe addresses as sent', async () => {
      const signer = privateKeyToAccount(generatePrivateKey());
      const safe: Address = `0x${faker.string.hexadecimal({ length: 40, casing: 'lower', prefix: '' })}`;
      const registerDeviceDto = await buildInputDto(1);
      registerDeviceDto.deviceType = DeviceType.Web;
      registerDeviceDto.safeRegistrations[0].safes = [safe];
      registerDeviceDto.safeRegistrations[0].signatures = [
        await signer.signMessage({
          message: {
            raw: keccak256(
              toBytes(
                `gnosis-safe${registerDeviceDto.timestamp}${registerDeviceDto.uuid}${registerDeviceDto.cloudMessagingToken}${safe}`,
              ),
            ),
          },
        }),
      ];

      await request(app.getHttpServer())
        .post('/v1/register/notifications')
        .send(registerDeviceDto)
        .expect(200);

      expect(notificationServiceV2.upsertSubscriptions).toHaveBeenCalledWith(
        expect.objectContaining({
          authPayload: expect.objectContaining({
            signer_address: signer.address,
          }),
          upsertSubscriptionsDto: expect.objectContaining({
            safes: [expect.objectContaining({ address: safe })],
          }),
        }),
      );
    });

    it('Should return 422 if safeRegistrations is missing', async () => {
      const registerDeviceDto = await buildInputDto();

      await request(app.getHttpServer())
        .post('/v1/register/notifications')
        .send({ ...registerDeviceDto, safeRegistrations: undefined })
        .expect({
          statusCode: 422,
          code: 'invalid_type',
          expected: 'array',
          path: ['safeRegistrations'],
          message: 'Invalid input: expected array, received undefined',
        });

      expect(notificationServiceV2.deleteDevice).not.toHaveBeenCalled();
      expect(notificationServiceV2.upsertSubscriptions).not.toHaveBeenCalled();
    });

    describe.each(Object.values(DeviceType))('for %s devices', (deviceType) => {
      // A signature is r (32 bytes) | s (32 bytes) | v; 66 = "0x" + r
      const withR = (signature: string, r: number): string =>
        `${numberToHex(r, { size: 32 })}${signature.slice(66)}`;

      it.each([
        [
          'of invalid length',
          (signature: string): string => signature.slice(0, -2),
        ],
        [
          'with an invalid v',
          (signature: string): string => `${signature.slice(0, -2)}05`,
        ],
        ['with a zero r', (signature: string): string => withR(signature, 0)],
        // No point on secp256k1 has x = 5
        [
          'with an r off the curve',
          (signature: string): string => withR(signature, 5),
        ],
      ])(
        'Should return 422 for a signature %s',
        async (_, malformSignature) => {
          const registerDeviceDto = await buildInputDto(1);
          registerDeviceDto.deviceType = deviceType;
          const [safeRegistration] = registerDeviceDto.safeRegistrations;
          safeRegistration.safes = [
            getAddress(faker.finance.ethereumAddress()),
          ];
          safeRegistration.signatures = [
            malformSignature(safeRegistration.signatures[0]),
          ];

          await request(app.getHttpServer())
            .post('/v1/register/notifications')
            .send(registerDeviceDto)
            .expect({
              statusCode: 422,
              message: 'Invalid signature',
            });

          expect(notificationServiceV2.deleteDevice).not.toHaveBeenCalled();
          expect(
            notificationServiceV2.upsertSubscriptions,
          ).not.toHaveBeenCalled();
        },
      );
    });
  });

  describe('DELETE /chains/:chainId/notifications/devices/:uuid', () => {
    it('Success', async () => {
      const uuid = faker.string.uuid();
      const chain = chainBuilder().build();
      const expectedProviderURL = `${chain.transactionService}/api/v1/notifications/devices/${uuid}`;
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : rejectForUrl(url),
      );
      networkService.delete.mockImplementation(({ url }) =>
        url === expectedProviderURL
          ? Promise.resolve({ data: rawify({}), status: 200 })
          : rejectForUrl(url),
      );

      await request(app.getHttpServer())
        .delete(`/v1/chains/${chain.chainId}/notifications/devices/${uuid}`)
        .expect(200)
        .expect({});
      expect(notificationServiceV2.deleteDevice).toHaveBeenCalledTimes(1);
      expect(notificationServiceV2.deleteDevice).toHaveBeenCalledWith(uuid);
    });

    it('Should throw when the notificationServiceV2 throws a NotFoundException', async () => {
      const uuid = faker.string.uuid();
      const chain = chainBuilder().build();
      notificationServiceV2.deleteDevice.mockRejectedValue(
        new NotFoundException(),
      );
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : rejectForUrl(url),
      );

      networkService.delete.mockImplementation(({ url }) =>
        url ===
        `${chain.transactionService}/api/v1/notifications/devices/${uuid}`
          ? Promise.resolve({ data: rawify({}), status: 200 })
          : rejectForUrl(url),
      );

      await request(app.getHttpServer())
        .delete(`/v1/chains/${chain.chainId}/notifications/devices/${uuid}`)
        .expect(404);

      expect(notificationServiceV2.deleteDevice).toHaveBeenCalledTimes(1);
    });

    it('Should throw when the notificationServiceV2 throws a non-NotFoundException error', async () => {
      const uuid = faker.string.uuid();
      const chain = chainBuilder().build();
      notificationServiceV2.deleteDevice.mockRejectedValue(new Error());
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : rejectForUrl(url),
      );

      networkService.delete.mockImplementation(({ url }) =>
        url ===
        `${chain.transactionService}/api/v1/notifications/devices/${uuid}`
          ? Promise.resolve({ data: rawify({}), status: 200 })
          : rejectForUrl(url),
      );

      await request(app.getHttpServer())
        .delete(`/v1/chains/${chain.chainId}/notifications/devices/${uuid}`)
        .expect(500);

      expect(notificationServiceV2.deleteDevice).toHaveBeenCalledTimes(1);
      expect(networkService.delete).not.toHaveBeenCalledTimes(1);
    });
  });

  describe('DELETE /chains/:chainId/notifications/devices/:uuid/safes/:safeAddress', () => {
    it('Success', async () => {
      const uuid = faker.string.uuid();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const chain = chainBuilder().build();
      // ValidationPipe checksums safeAddress param
      const expectedProviderURL = `${chain.transactionService}/api/v1/notifications/devices/${uuid}/safes/${safeAddress}`;
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : rejectForUrl(url),
      );
      networkService.delete.mockImplementation(({ url }) =>
        url === expectedProviderURL
          ? Promise.resolve({ data: rawify({}), status: 200 })
          : rejectForUrl(url),
      );

      await request(app.getHttpServer())
        .delete(
          `/v1/chains/${chain.chainId}/notifications/devices/${uuid}/safes/${safeAddress}`,
        )
        .expect(200)
        .expect({});

      expect(notificationServiceV2.deleteSubscription).toHaveBeenCalledTimes(1);
      expect(notificationServiceV2.deleteSubscription).toHaveBeenCalledWith({
        deviceUuid: uuid,
        chainId: chain.chainId,
        safeAddress: safeAddress,
      });
    });

    it('Should throw when the notificationServiceV2 throws a NotFoundException', async () => {
      const uuid = faker.string.uuid();
      const chain = chainBuilder().build();
      notificationServiceV2.deleteDevice.mockRejectedValue(
        new NotFoundException(),
      );
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : rejectForUrl(url),
      );

      networkService.delete.mockImplementation(({ url }) =>
        url ===
        `${chain.transactionService}/api/v1/notifications/devices/${uuid}`
          ? Promise.resolve({ data: rawify({}), status: 200 })
          : rejectForUrl(url),
      );

      await request(app.getHttpServer())
        .delete(`/v1/chains/${chain.chainId}/notifications/devices/${uuid}`)
        .expect(404);

      expect(notificationServiceV2.deleteDevice).toHaveBeenCalledTimes(1);
    });

    it('Should throw when the notificationServiceV2 throws a non-NotFoundException error', async () => {
      const uuid = faker.string.uuid();
      const chain = chainBuilder().build();
      notificationServiceV2.deleteDevice.mockRejectedValue(new Error());
      networkService.get.mockImplementation(({ url }) =>
        url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : rejectForUrl(url),
      );

      networkService.delete.mockImplementation(({ url }) =>
        url ===
        `${chain.transactionService}/api/v1/notifications/devices/${uuid}`
          ? Promise.resolve({ data: rawify({}), status: 200 })
          : rejectForUrl(url),
      );

      await request(app.getHttpServer())
        .delete(`/v1/chains/${chain.chainId}/notifications/devices/${uuid}`)
        .expect(500);

      expect(notificationServiceV2.deleteDevice).toHaveBeenCalledTimes(1);
      expect(networkService.delete).not.toHaveBeenCalledTimes(1);
    });
  });
});
