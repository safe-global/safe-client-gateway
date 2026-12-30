// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import type { Address } from 'viem';
import { AccountAuthorizationAction } from '#/modules/users/routes/entities/account-authorization.entity';

export class WalletAccountAuthorizationRequestDto {
  @ApiProperty({
    enum: [
      AccountAuthorizationAction.LinkWallet,
      AccountAuthorizationAction.RemoveWallet,
    ],
  })
  public readonly action!:
    | typeof AccountAuthorizationAction.LinkWallet
    | typeof AccountAuthorizationAction.RemoveWallet;

  @ApiProperty()
  public readonly walletAddress!: Address;
}

export class DeleteAccountAuthorizationRequestDto {
  @ApiProperty({ enum: [AccountAuthorizationAction.DeleteAccount] })
  public readonly action!: typeof AccountAuthorizationAction.DeleteAccount;
}
