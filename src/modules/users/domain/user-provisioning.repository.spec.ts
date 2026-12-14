// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { ZodError } from 'zod';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { AuthServiceApi } from '#/modules/users/datasources/auth-service-api.service';
import { provisionedUserResponseBuilder } from '#/modules/users/domain/entities/__tests__/provisioned-user.builder';
import { UserProvisioningRepository } from '#/modules/users/domain/user-provisioning.repository';
import { rawify } from '#/validation/entities/raw.entity';

const authServiceApiMock = {
  provisionUser: vi.fn(),
} as MockedObject<AuthServiceApi>;

describe('UserProvisioningRepository', () => {
  let target: UserProvisioningRepository;

  beforeEach(() => {
    vi.resetAllMocks();
    target = new UserProvisioningRepository(authServiceApiMock);
  });

  it('returns the user id as a dashed UUID', async () => {
    const identity = { email: faker.internet.email() };
    const userId = faker.string.uuid();
    authServiceApiMock.provisionUser.mockResolvedValue(
      rawify(
        provisionedUserResponseBuilder()
          .with('userId', userId.replaceAll('-', ''))
          .build(),
      ),
    );

    await expect(target.provision(identity)).resolves.toBe(userId);
    expect(authServiceApiMock.provisionUser).toHaveBeenCalledExactlyOnceWith(
      identity,
    );
  });

  it('sends the address checksummed', async () => {
    const address = faker.finance.ethereumAddress().toLowerCase();
    authServiceApiMock.provisionUser.mockResolvedValue(
      rawify(provisionedUserResponseBuilder().build()),
    );

    await target.provision({ address: address as Address });

    expect(authServiceApiMock.provisionUser).toHaveBeenCalledExactlyOnceWith({
      address: getAddress(address),
    });
  });

  it('throws a ZodError for two identities, without calling safe-auth-service', async () => {
    const identity = {
      auth0Sub: faker.string.alphanumeric(),
      email: faker.internet.email(),
    };

    await expect(target.provision(identity)).rejects.toThrow(ZodError);
    expect(authServiceApiMock.provisionUser).not.toHaveBeenCalled();
  });

  it('throws a ZodError for a response the schema refuses', async () => {
    authServiceApiMock.provisionUser.mockResolvedValue(rawify({}));

    await expect(
      target.provision({ email: faker.internet.email() }),
    ).rejects.toThrow(ZodError);
  });

  it('forwards the error of the datasource', async () => {
    const failure = new DataSourceError(
      faker.lorem.sentence(),
      faker.internet.httpStatusCode(),
    );
    authServiceApiMock.provisionUser.mockRejectedValue(failure);

    await expect(
      target.provision({ email: faker.internet.email() }),
    ).rejects.toBe(failure);
  });
});
