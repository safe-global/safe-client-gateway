// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { SiweDto } from '#/modules/auth/routes/entities/siwe.dto.entity';
import { siweMessageBuilder } from '#/modules/siwe/domain/entities/__tests__/siwe-message.builder';
import type { ISiweRepository } from '#/modules/siwe/domain/siwe.repository.interface';
import type { AccountAuthorization } from '#/modules/users/domain/entities/account-authorization-challenge.entity';
import type { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import type { AccountAuthorizationService } from '#/modules/users/routes/account-authorization.service';
import { AccountAuthorizationAction } from '#/modules/users/routes/entities/account-authorization.entity';
import { UsersService } from '#/modules/users/routes/users.service';
import type { HttpRequest } from '#/routes/common/http/http-request.utils';

describe('UsersService', () => {
  const usersRepository = {
    addWalletToUser: vi.fn(),
    delete: vi.fn(),
    deleteWalletFromUser: vi.fn(),
  } as MockedObject<IUsersRepository>;
  const siweRepository = {
    getValidatedSiweMessage: vi.fn(),
  } as MockedObject<ISiweRepository>;
  const accountAuthorization = {
    authorize: vi.fn(),
  } as MockedObject<AccountAuthorizationService>;
  const target = new UsersService(
    usersRepository,
    siweRepository,
    accountAuthorization,
  );

  const request = { headers: {}, cookies: {} } as HttpRequest;
  const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
  const authorization: AccountAuthorization = {
    method: 'siwe',
    binding: faker.string.hexadecimal({ length: 64, prefix: '' }),
  };

  beforeEach(() => {
    vi.resetAllMocks();
    accountAuthorization.authorize.mockResolvedValue(authorization);
  });

  it('should authorize linking the wallet that signed the SIWE message', async () => {
    const message = siweMessageBuilder().build();
    siweRepository.getValidatedSiweMessage.mockResolvedValue(message);
    const siweDto = {
      message: faker.lorem.sentence(),
      signature: faker.string.hexadecimal({
        length: 130,
      }) as SiweDto['signature'],
    };

    await target.addWalletToUser({ authPayload, siweDto, request });

    expect(accountAuthorization.authorize).toHaveBeenCalledWith(
      request,
      authPayload,
      {
        action: AccountAuthorizationAction.LinkWallet,
        walletAddress: message.address,
      },
    );
    expect(usersRepository.addWalletToUser).toHaveBeenCalledWith({
      authPayload,
      walletAddress: message.address,
      authorization,
    });
  });

  it('should authorize removing the requested wallet', async () => {
    const walletAddress = getAddress(faker.finance.ethereumAddress());

    await target.deleteWalletFromUser({ authPayload, walletAddress, request });

    expect(accountAuthorization.authorize).toHaveBeenCalledWith(
      request,
      authPayload,
      {
        action: AccountAuthorizationAction.RemoveWallet,
        walletAddress,
      },
    );
    expect(usersRepository.deleteWalletFromUser).toHaveBeenCalledWith({
      authPayload,
      walletAddress,
      authorization,
    });
  });

  it('should authorize deleting the account', async () => {
    await target.delete(authPayload, request);

    expect(accountAuthorization.authorize).toHaveBeenCalledWith(
      request,
      authPayload,
      { action: AccountAuthorizationAction.DeleteAccount },
    );
    expect(usersRepository.delete).toHaveBeenCalledWith(
      authPayload,
      authorization,
    );
  });

  it('should not write when authorization fails', async () => {
    const error = new Error(faker.lorem.word());
    accountAuthorization.authorize.mockRejectedValue(error);

    await expect(target.delete(authPayload, request)).rejects.toThrow(error);

    expect(usersRepository.delete).not.toHaveBeenCalled();
  });
});
