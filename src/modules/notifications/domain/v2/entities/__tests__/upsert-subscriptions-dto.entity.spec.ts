// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import { faker } from '@faker-js/faker';
import { type Address, getAddress } from 'viem';
import type { DeviceType } from '#/modules/notifications/domain/v2/entities/device-type.entity';
import { NotificationType } from '#/modules/notifications/domain/v2/entities/notification-type.entity';
import { UpsertSubscriptionsDtoSchema } from '#/modules/notifications/domain/v2/entities/upsert-subscriptions.dto.entity';
import { upsertSubscriptionsDtoBuilder } from '#/modules/notifications/routes/v2/entities/__tests__/upsert-subscriptions.dto.builder';

describe('UpsertSubscriptionsDtoSchema', () => {
  it('should validate a valid UpsertSubscriptionsDto', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(result.success).toBe(true);
  });

  it('should require cloudMessagingToken', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
    // @ts-expect-error - testing required field
    upsertSubscriptionsDto.cloudMessagingToken = undefined;

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'invalid_type',
        expected: 'string',
        message: 'Invalid input: expected string, received undefined',
        path: ['cloudMessagingToken'],
      },
    ]);
  });

  it('should require safes', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
    // @ts-expect-error - testing required field
    upsertSubscriptionsDto.safes = undefined;

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'invalid_type',
        expected: 'array',
        message: 'Invalid input: expected array, received undefined',
        path: ['safes'],
      },
    ]);
  });

  it('should require deviceType', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
    // @ts-expect-error - testing required field
    upsertSubscriptionsDto.deviceType = undefined;

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'invalid_value',
        message: 'Invalid option: expected one of "ANDROID"|"IOS"|"WEB"',
        path: ['deviceType'],
        values: ['ANDROID', 'IOS', 'WEB'],
      },
    ]);
  });

  it('should not allow non-deviceType values for deviceType', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('deviceType', 'not-a-device-type' as DeviceType)
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'invalid_value',
        message: 'Invalid option: expected one of "ANDROID"|"IOS"|"WEB"',
        path: ['deviceType'],
        values: ['ANDROID', 'IOS', 'WEB'],
      },
    ]);
  });

  it('should not allow non-UUID values for deviceUuid', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('deviceUuid', 'not-a-uuid' as UUID)
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues[0]).toMatchObject({
      code: 'invalid_format',
      format: 'uuid',
      message: 'Invalid UUID',
      origin: 'string',
      path: ['deviceUuid'],
    });
  });

  it('should allow a nullish deviceUuid, defaulting to null', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder().build();
    // @ts-expect-error - inferred type doesn't allow optional properties
    upsertSubscriptionsDto.deviceUuid = undefined;

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(result.success && result.data.deviceUuid).toBe(null);
  });

  it('should require safes[number].chainId', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('safes', [
        {
          chainId: faker.string.numeric(),
          address: getAddress(faker.finance.ethereumAddress()),
          notificationTypes: faker.helpers.arrayElements(
            Object.values(NotificationType),
          ),
        },
      ])
      .build();
    // @ts-expect-error - testing required field
    upsertSubscriptionsDto.safes[0].chainId = undefined;

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'invalid_type',
        expected: 'string',
        message: 'Invalid input: expected string, received undefined',
        path: ['safes', 0, 'chainId'],
      },
    ]);
  });

  it('should require safes[number].address', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('safes', [
        {
          chainId: faker.string.numeric(),
          address: getAddress(faker.finance.ethereumAddress()),
          notificationTypes: faker.helpers.arrayElements(
            Object.values(NotificationType),
          ),
        },
      ])
      .build();
    // @ts-expect-error - testing required field
    upsertSubscriptionsDto.safes[0].address = undefined;

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'invalid_type',
        expected: 'string',
        message: 'Invalid input: expected string, received undefined',
        path: ['safes', 0, 'address'],
      },
    ]);
  });

  it('should require safes[number].notificationTypes', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('safes', [
        {
          chainId: faker.string.numeric(),
          address: getAddress(faker.finance.ethereumAddress()),
          notificationTypes: faker.helpers.arrayElements(
            Object.values(NotificationType),
          ),
        },
      ])
      .build();
    // @ts-expect-error - testing required field
    upsertSubscriptionsDto.safes[0].notificationTypes = undefined;

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'invalid_type',
        expected: 'array',
        message: 'Invalid input: expected array, received undefined',
        path: ['safes', 0, 'notificationTypes'],
      },
    ]);
  });

  it('should checksum safes[number].address', () => {
    const nonChecksummedAddress = faker.finance.ethereumAddress().toLowerCase();
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('safes', [
        {
          chainId: faker.string.numeric(),
          address: nonChecksummedAddress as Address,
          notificationTypes: faker.helpers.arrayElements(
            Object.values(NotificationType),
          ),
        },
      ])
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(result.success && result.data.safes[0].address).toBe(
      getAddress(nonChecksummedAddress),
    );
  });

  it('should only allow NotificationType values for safes[number].notificationTypes', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('safes', [
        {
          chainId: faker.string.numeric(),
          address: getAddress(faker.finance.ethereumAddress()),
          notificationTypes: ['not-a-notification-type' as NotificationType],
        },
      ])
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'invalid_value',
        message:
          'Invalid option: expected one of "CONFIRMATION_REQUEST"|"DELETED_MULTISIG_TRANSACTION"|"EXECUTED_MULTISIG_TRANSACTION"|"INCOMING_ETHER"|"INCOMING_TOKEN"|"MESSAGE_CONFIRMATION_REQUEST"|"MODULE_TRANSACTION"',
        path: ['safes', 0, 'notificationTypes', 0],
        values: [
          'CONFIRMATION_REQUEST',
          'DELETED_MULTISIG_TRANSACTION',
          'EXECUTED_MULTISIG_TRANSACTION',
          'INCOMING_ETHER',
          'INCOMING_TOKEN',
          'MESSAGE_CONFIRMATION_REQUEST',
          'MODULE_TRANSACTION',
        ],
      },
    ]);
  });

  it('should allow a cloudMessagingToken of 255 characters', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('cloudMessagingToken', faker.string.alphanumeric({ length: 255 }))
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(result.success).toBe(true);
  });

  it('should not allow a cloudMessagingToken longer than 255 characters', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('cloudMessagingToken', faker.string.alphanumeric({ length: 256 }))
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues[0]).toMatchObject({
      code: 'too_big',
      maximum: 255,
      path: ['cloudMessagingToken'],
    });
  });

  it('should not allow null bytes in cloudMessagingToken', () => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('cloudMessagingToken', `${faker.string.alphanumeric()}\u0000`)
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'custom',
        message: 'Must not contain null bytes',
        path: ['cloudMessagingToken'],
      },
    ]);
  });

  it.each([
    ['a null byte', `${faker.string.numeric()}\u0000`],
    [
      'a non-numeric value',
      faker.string.alpha({ length: { min: 1, max: 10 } }),
    ],
    ['a value longer than 78 characters', faker.string.numeric(79)],
  ])('should not allow %s for safes[number].chainId', (_, chainId) => {
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('safes', [
        {
          chainId,
          address: getAddress(faker.finance.ethereumAddress()),
          notificationTypes: faker.helpers.arrayElements(
            Object.values(NotificationType),
          ),
        },
      ])
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues[0]).toMatchObject({
      code: 'custom',
      path: ['safes', 0, 'chainId'],
    });
  });

  it('should not allow the same Safe twice in safes', () => {
    const chainId = faker.string.numeric();
    const address = faker.finance.ethereumAddress();
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('safes', [
        {
          chainId,
          address: getAddress(address),
          notificationTypes: [NotificationType.INCOMING_ETHER],
        },
        {
          chainId,
          // Different casing must still count as the same Safe
          address: address.toLowerCase() as Address,
          notificationTypes: [NotificationType.INCOMING_TOKEN],
        },
      ])
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'custom',
        message: 'Duplicate Safe',
        path: ['safes', 1],
      },
    ]);
  });

  it('should allow the same Safe address on different chains', () => {
    const [chainId, otherChainId] = faker.helpers.uniqueArray(
      () => faker.string.numeric(),
      2,
    );
    const address = getAddress(faker.finance.ethereumAddress());
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('safes', [
        {
          chainId,
          address,
          notificationTypes: [NotificationType.INCOMING_ETHER],
        },
        {
          chainId: otherChainId,
          address,
          notificationTypes: [NotificationType.INCOMING_ETHER],
        },
      ])
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(result.success).toBe(true);
  });

  it('should not allow the same notification type twice in a Safe', () => {
    const notificationType = faker.helpers.arrayElement(
      Object.values(NotificationType),
    );
    const upsertSubscriptionsDto = upsertSubscriptionsDtoBuilder()
      .with('safes', [
        {
          chainId: faker.string.numeric(),
          address: getAddress(faker.finance.ethereumAddress()),
          notificationTypes: [notificationType, notificationType],
        },
      ])
      .build();

    const result = UpsertSubscriptionsDtoSchema.safeParse(
      upsertSubscriptionsDto,
    );

    expect(!result.success && result.error.issues).toStrictEqual([
      {
        code: 'custom',
        message: 'Duplicate notification type',
        path: ['safes', 0, 'notificationTypes'],
      },
    ]);
  });
});
