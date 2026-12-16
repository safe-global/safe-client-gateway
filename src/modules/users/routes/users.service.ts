// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject } from '@nestjs/common';
import type { Address } from 'viem';
import { getEnumKey } from '#/domain/common/utils/enum';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { SiweDto } from '#/modules/auth/routes/entities/siwe.dto.entity';
import { ISiweRepository } from '#/modules/siwe/domain/siwe.repository.interface';
import { UserStatus } from '#/modules/users/domain/entities/user.entity';
import { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import { AccountAuthorizationService } from '#/modules/users/routes/account-authorization.service';
import { AccountAuthorizationAction } from '#/modules/users/routes/entities/account-authorization.entity';
import type { CreatedUserWithWallet } from '#/modules/users/routes/entities/created-user-with-wallet.entity';
import type { UserWithWallets } from '#/modules/users/routes/entities/user-with-wallets.entity';
import type { WalletAddedToUser } from '#/modules/users/routes/entities/wallet-added-to-user.entity';
import type { HttpRequest } from '#/routes/common/http/http-request.utils';

export class UsersService {
  public constructor(
    @Inject(IUsersRepository)
    private readonly usersRepository: IUsersRepository,
    @Inject(ISiweRepository)
    private readonly siweRepository: ISiweRepository,
    private readonly accountAuthorization: AccountAuthorizationService,
  ) {}

  public async createWithWallet(
    authPayload: AuthPayload,
  ): Promise<CreatedUserWithWallet> {
    return await this.usersRepository.createWithWallet({
      status: getEnumKey(UserStatus, UserStatus.ACTIVE),
      authPayload,
    });
  }

  public async getWithWallets(
    authPayload: AuthPayload,
  ): Promise<UserWithWallets> {
    return await this.usersRepository.getWithWallets(authPayload);
  }

  public async addWalletToUser(args: {
    authPayload: AuthPayload;
    siweDto: SiweDto;
    request: HttpRequest;
  }): Promise<WalletAddedToUser> {
    const message = await this.siweRepository.getValidatedSiweMessage(
      args.siweDto,
    );

    const authorizationBinding = await this.accountAuthorization.assertFresh(
      args.request,
      args.authPayload,
      {
        action: AccountAuthorizationAction.LinkWallet,
        walletAddress: message.address,
      },
    );

    return await this.usersRepository.addWalletToUser({
      authPayload: args.authPayload,
      walletAddress: message.address,
      authorizationBinding,
    });
  }

  public async delete(
    authPayload: AuthPayload,
    request: HttpRequest,
  ): Promise<void> {
    const authorizationBinding = await this.accountAuthorization.assertFresh(
      request,
      authPayload,
      {
        action: AccountAuthorizationAction.DeleteAccount,
      },
    );
    return await this.usersRepository.delete(authPayload, authorizationBinding);
  }

  public async deleteWalletFromUser(args: {
    authPayload: AuthPayload;
    walletAddress: Address;
    request: HttpRequest;
  }): Promise<void> {
    const authorizationBinding = await this.accountAuthorization.assertFresh(
      args.request,
      args.authPayload,
      {
        action: AccountAuthorizationAction.RemoveWallet,
        walletAddress: args.walletAddress,
      },
    );
    return await this.usersRepository.deleteWalletFromUser({
      authPayload: args.authPayload,
      walletAddress: args.walletAddress,
      authorizationBinding,
    });
  }
}
