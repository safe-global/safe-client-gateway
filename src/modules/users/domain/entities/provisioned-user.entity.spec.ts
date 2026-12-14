// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { provisionedUserResponseBuilder } from '#/modules/users/domain/entities/__tests__/provisioned-user.builder';
import {
  ProvisionedUserSchema,
  ProvisionIdentitySchema,
} from '#/modules/users/domain/entities/provisioned-user.entity';

describe('ProvisionIdentitySchema', () => {
  it.each([
    ['an Auth0 sub', (): object => ({ auth0Sub: faker.string.alphanumeric() })],
    [
      'an address',
      (): object => ({ address: getAddress(faker.finance.ethereumAddress()) }),
    ],
    ['an email', (): object => ({ email: faker.internet.email() })],
  ])('should validate %s', (_name, createIdentity) => {
    const identity = createIdentity();

    const result = ProvisionIdentitySchema.safeParse(identity);

    expect(result.success).toBe(true);
    expect(result.data).toStrictEqual(identity);
  });

  it('should checksum the address', () => {
    const address = faker.finance.ethereumAddress().toLowerCase();

    const result = ProvisionIdentitySchema.safeParse({ address });

    expect(result.success).toBe(true);
    expect(result.data).toStrictEqual({
      address: getAddress(address),
    });
  });

  it.each([
    ['no identity', (): object => ({})],
    [
      'two identities',
      (): object => ({
        auth0Sub: faker.string.alphanumeric(),
        email: faker.internet.email(),
      }),
    ],
    [
      'an unknown key',
      (): object => ({
        email: faker.internet.email(),
        [faker.word.noun()]: faker.word.noun(),
      }),
    ],
    ['an empty Auth0 sub', (): object => ({ auth0Sub: '' })],
    ['an invalid address', (): object => ({ address: faker.string.numeric() })],
    ['an invalid email', (): object => ({ email: faker.word.noun() })],
  ])('should not validate %s', (_name, createIdentity) => {
    const result = ProvisionIdentitySchema.safeParse(createIdentity());

    expect(result.success).toBe(false);
  });
});

describe('ProvisionedUserSchema', () => {
  it('should give the user id as a dashed UUID', () => {
    const userId = faker.string.uuid();
    const response = provisionedUserResponseBuilder()
      .with('userId', userId.replaceAll('-', ''))
      .build();

    const result = ProvisionedUserSchema.safeParse(response);

    expect(result.success).toBe(true);
    expect(result.data).toStrictEqual({ userId });
  });

  it.each([
    ['dashed', (): string => faker.string.uuid()],
    [
      'too short',
      (): string =>
        faker.string.hexadecimal({ length: 31, casing: 'lower', prefix: '' }),
    ],
    [
      'uppercase',
      (): string => faker.string.uuid().replaceAll('-', '').toUpperCase(),
    ],
    [
      'not hexadecimal',
      (): string => faker.string.fromCharacters('ghijkl', 32),
    ],
  ])('should not validate a %s user id', (_name, createUserId) => {
    const response = provisionedUserResponseBuilder()
      .with('userId', createUserId())
      .build();

    const result = ProvisionedUserSchema.safeParse(response);

    expect(result.success).toBe(false);
  });

  it('should not validate a response without the user id', () => {
    const result = ProvisionedUserSchema.safeParse({});

    expect(result.success).toBe(false);
  });
});
