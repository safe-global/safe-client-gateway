// SPDX-License-Identifier: FSL-1.1-MIT
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeaders,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Address } from 'viem';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import {
  SiweDto,
  SiweDtoSchema,
} from '#/modules/auth/routes/entities/siwe.dto.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { AccountAuthorizationService } from '#/modules/users/routes/account-authorization.service';
import {
  AccountAuthorizationAction,
  AccountAuthorizationChallengeResponse,
  AccountAuthorizationHeader,
  type AccountAuthorizationRequest,
  AccountAuthorizationRequestSchema,
} from '#/modules/users/routes/entities/account-authorization.entity';
import { CreatedUserWithWallet } from '#/modules/users/routes/entities/created-user-with-wallet.entity';
import { UserWithWallets } from '#/modules/users/routes/entities/user-with-wallets.entity';
import { WalletAddedToUser } from '#/modules/users/routes/entities/wallet-added-to-user.entity';
import { AccountAuthorizationRateLimitGuard } from '#/modules/users/routes/guards/account-authorization-rate-limit.guard';
import { AccountOriginGuard } from '#/modules/users/routes/guards/account-origin.guard';
import { UsersService } from '#/modules/users/routes/users.service';
import { Auth } from '#/routes/common/auth/auth.decorator';
import type { HttpRequest } from '#/routes/common/http/http-request.utils';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

const authorizationHeaders = [
  {
    name: AccountAuthorizationHeader.Challenge,
    required: false,
    description: 'SIWE authorization challenge ID',
  },
  {
    name: AccountAuthorizationHeader.Signature,
    required: false,
    description: 'Current signer signature over the challenge message',
  },
];

@ApiTags('users')
@Controller({ path: 'users', version: '1' })
export class UsersController {
  public constructor(
    private readonly usersService: UsersService,
    private readonly accountAuthorization: AccountAuthorizationService,
  ) {}

  @ApiOperation({
    summary: 'Get user with wallets',
    description:
      'Retrieves the authenticated user information along with all associated wallet addresses.',
  })
  @ApiOkResponse({
    type: UserWithWallets,
    description:
      'User information with associated wallets retrieved successfully',
  })
  @ApiUnauthorizedResponse({
    description: 'Authentication required - valid JWT token must be provided',
  })
  @ApiNotFoundResponse({
    description:
      'User not found - the authenticated wallet is not associated with any user',
  })
  @Get()
  @UseGuards(AuthGuard)
  public async getWithWallets(
    @Auth() authPayload: AuthPayload,
  ): Promise<UserWithWallets> {
    return await this.usersService.getWithWallets(authPayload);
  }

  @ApiOperation({
    summary: 'Delete user',
    description:
      'Deletes the authenticated user and all associated data including wallets and account information.',
  })
  @ApiNoContentResponse({
    description: 'User deleted successfully',
  })
  @ApiUnauthorizedResponse({
    description: 'Authentication required - valid JWT token must be provided',
  })
  @ApiNotFoundResponse({
    description:
      'User not found - the authenticated wallet is not associated with any user',
  })
  @ApiConflictResponse({
    description:
      'User is the last admin of at least one workspace - promote another admin or delete the workspace first',
  })
  @ApiHeaders(authorizationHeaders)
  @ApiForbiddenResponse({
    description: 'Untrusted origin or fresh account authorization required',
  })
  @Delete()
  @UseGuards(AuthGuard, AccountOriginGuard)
  public async delete(
    @Auth() authPayload: AuthPayload,
    @Req() request: HttpRequest,
  ): Promise<void> {
    return await this.usersService.delete(authPayload, request);
  }

  @ApiOperation({
    summary: 'Issue a fresh account authorization challenge for a SIWE session',
  })
  @ApiBody({
    schema: {
      oneOf: [
        {
          type: 'object',
          required: ['action', 'walletAddress'],
          properties: {
            action: {
              type: 'string',
              enum: [
                AccountAuthorizationAction.LinkWallet,
                AccountAuthorizationAction.RemoveWallet,
              ],
            },
            walletAddress: { type: 'string' },
          },
        },
        {
          type: 'object',
          required: ['action'],
          properties: {
            action: {
              type: 'string',
              enum: [AccountAuthorizationAction.DeleteAccount],
            },
          },
        },
      ],
    },
  })
  @ApiCreatedResponse({ type: AccountAuthorizationChallengeResponse })
  @ApiForbiddenResponse({
    description: 'Untrusted origin or missing SIWE session',
  })
  @ApiTooManyRequestsResponse({ description: 'Rate limit reached' })
  @Header('Cache-Control', 'no-store')
  @Post('/authorization-challenges')
  @UseGuards(AuthGuard, AccountOriginGuard, AccountAuthorizationRateLimitGuard)
  public async issueAuthorizationChallenge(
    @Auth() authPayload: AuthPayload,
    @Req() request: HttpRequest,
    @Body(new ValidationPipe(AccountAuthorizationRequestSchema))
    action: AccountAuthorizationRequest,
  ): Promise<AccountAuthorizationChallengeResponse> {
    return await this.accountAuthorization.issue(request, authPayload, action);
  }

  // @todo move wallet methods to Wallet controller
  @ApiOperation({
    summary: 'Create user with wallet',
    description:
      'Creates a new user account associated with the authenticated wallet address.',
  })
  @ApiCreatedResponse({
    type: CreatedUserWithWallet,
    description: 'User created successfully with wallet association',
  })
  @ApiUnauthorizedResponse({
    description: 'Authentication required - valid JWT token must be provided',
  })
  @ApiConflictResponse({
    description:
      'Wallet already exists - this wallet is already associated with a user',
  })
  @ApiForbiddenResponse({ description: 'Untrusted origin' })
  @Post('/wallet')
  @UseGuards(AuthGuard, AccountOriginGuard)
  public async createWithWallet(
    @Auth() authPayload: AuthPayload,
  ): Promise<CreatedUserWithWallet> {
    return await this.usersService.createWithWallet(authPayload);
  }

  @ApiOperation({
    summary: 'Add wallet to user',
    description:
      'Associates an additional wallet address with the authenticated user account using Sign-In with Ethereum (SiWE) verification.',
  })
  @ApiBody({
    type: SiweDto,
    description:
      'Sign-In with Ethereum message and signature for the wallet to add',
  })
  @ApiOkResponse({
    type: WalletAddedToUser,
    description: 'Wallet added to user successfully',
  })
  @ApiUnauthorizedResponse({
    description: 'Authentication required or invalid SiWE message/signature',
  })
  @ApiConflictResponse({
    description:
      'Wallet already exists - this wallet is already associated with a user',
  })
  @ApiNotFoundResponse({
    description:
      'User not found - the authenticated wallet is not associated with any user',
  })
  @ApiHeaders(authorizationHeaders)
  @ApiForbiddenResponse({
    description: 'Untrusted origin or fresh account authorization required',
  })
  @Post('/wallet/add')
  @UseGuards(AuthGuard, AccountOriginGuard)
  public async addWalletToUser(
    @Auth() authPayload: AuthPayload,
    @Body(new ValidationPipe(SiweDtoSchema))
    siweDto: SiweDto,
    @Req() request: HttpRequest,
  ): Promise<WalletAddedToUser> {
    return await this.usersService.addWalletToUser({
      authPayload,
      siweDto,
      request,
    });
  }

  @ApiOperation({
    summary: 'Remove wallet from user',
    description:
      'Removes a wallet address from the authenticated user account. Cannot remove the currently authenticated wallet.',
  })
  @ApiParam({
    name: 'walletAddress',
    type: 'string',
    description: 'Wallet address to remove (0x prefixed hex string)',
  })
  @ApiNoContentResponse({
    description: 'Wallet removed from user successfully',
  })
  @ApiUnauthorizedResponse({
    description: 'Authentication required - valid JWT token must be provided',
  })
  @ApiConflictResponse({
    description:
      'Cannot remove the current wallet - use a different wallet to authenticate',
  })
  @ApiNotFoundResponse({
    description: 'User or specified wallet not found',
  })
  @ApiHeaders(authorizationHeaders)
  @ApiForbiddenResponse({
    description: 'Untrusted origin or fresh account authorization required',
  })
  @Delete('/wallet/:walletAddress')
  @UseGuards(AuthGuard, AccountOriginGuard)
  public async deleteWalletFromUser(
    @Param('walletAddress', new ValidationPipe(AddressSchema))
    walletAddress: Address,
    @Auth() authPayload: AuthPayload,
    @Req() request: HttpRequest,
  ): Promise<void> {
    return await this.usersService.deleteWalletFromUser({
      authPayload,
      walletAddress,
      request,
    });
  }
}
