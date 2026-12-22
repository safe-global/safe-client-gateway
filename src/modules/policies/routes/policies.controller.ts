// SPDX-License-Identifier: FSL-1.1-MIT
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Address, Hex } from 'viem';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import { FeatureNotGrantedExceptionFilter } from '#/modules/entitlements/domain/exception-filters/feature-not-granted.exception-filter';
import {
  CreatePolicyConfigurationRequestDto,
  type CreatePolicyConfigurationRequestPayload,
  CreatePolicyConfigurationRequestResponse,
  CreatePolicyConfigurationRequestSchema,
  PolicyConfigurationRootSchema,
} from '#/modules/policies/routes/entities/create-policy-configuration-request.dto.entity';
import { PolicyConfigurationRequestDto } from '#/modules/policies/routes/entities/policy-configuration-request.dto.entity';
import { PolicyConfigurationRequestErrorResponse } from '#/modules/policies/routes/entities/policy-configuration-request-error-response.entity';
import { PolicyConfigurationRequestsService } from '#/modules/policies/routes/policy-configuration-requests.service';
import { Auth } from '#/routes/common/auth/auth.decorator';
import { SpaceIdPipe } from '#/routes/common/pipes/space-id.pipe';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('spaces')
@Controller({
  path: 'spaces/:spaceId/chains/:chainId/safes/:safeAddress/policies',
  version: '1',
})
@UseGuards(AuthGuard)
export class PoliciesController {
  public constructor(
    @Inject(PolicyConfigurationRequestsService)
    private readonly configurationRequestsService: PolicyConfigurationRequestsService,
  ) {}

  @ApiOperation({
    summary: 'Store the configurations of a delayed configuration request',
    description:
      "Stores the `Configuration[]` behind a `requestConfiguration(root)`, which publishes only the hash on-chain, so that the configurations a later `applyConfiguration` needs survive the delay. Call it after proposing the Safe transaction. The transaction must be this Safe's and call `requestConfiguration(root)` on the Safe's policy guard, directly or one level inside an official MultiSend batch, with the root recomputed from the configurations. It is either queued, and confirmed by a current owner or proposed by a proposer whose delegator is one, or executed, confirmed by a current owner, with the root still requested on-chain and neither applied, invalidated nor expired. Idempotent: storing the same root again is a no-op.",
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID the Safe belongs to',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '11155111',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address, must be registered to the Space',
  })
  @ApiBody({ type: CreatePolicyConfigurationRequestDto })
  @ApiCreatedResponse({ type: CreatePolicyConfigurationRequestResponse })
  @ApiBadRequestResponse({
    description:
      'Invalid space identifier, or the Safe holds the maximum number of active requests in this space',
  })
  @ApiUnprocessableEntityResponse({
    type: PolicyConfigurationRequestErrorResponse,
    description:
      "Invalid chain ID, Safe address or body, the chain has no policy engine, a policy is neither a known policy contract on the chain nor the zero address, the Safe transaction is unknown for this Safe, can no longer be executed, or does not call `requestConfiguration(root)` on the Safe's policy guard, an executed request's root is not pending on the policy guard, or it is neither confirmed by a current owner nor, while queued, proposed by a proposer of one. A rejected Safe transaction carries a `code`; `TRANSACTION_UNKNOWN` and `ROOT_NOT_PENDING` can clear once the indexers see the transaction, so clients may retry them.",
  })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  @ApiForbiddenResponse({
    description:
      'Access forbidden - user is not a member of this space, or the Safe is not in it',
  })
  @ApiResponse({
    status: HttpStatus.PAYMENT_REQUIRED,
    description:
      'The Space has no policies entitlement; nothing is stored. The body carries `{ code: "FEATURE_NOT_GRANTED", feature }`',
  })
  @Post('requests')
  @UseFilters(FeatureNotGrantedExceptionFilter)
  public async createConfigurationRequest(
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Body(new ValidationPipe(CreatePolicyConfigurationRequestSchema))
    payload: CreatePolicyConfigurationRequestPayload,
    @Auth() authPayload: AuthPayload,
  ): Promise<CreatePolicyConfigurationRequestResponse> {
    return await this.configurationRequestsService.create({
      spaceId,
      safe: { chainId, address: safeAddress },
      authPayload,
      payload,
    });
  }

  @ApiOperation({
    summary: 'Get the configurations of a stored configuration request',
    description:
      'Returns the `Configuration[]` stored behind a root for this Safe in this Space. The calldata of `requestConfiguration(root)` and `applyConfiguration` carries only the hash, so a client reviewing such a transaction reads the configurations here and recomputes the root from them. Read-only: nothing is stored, deleted or sent upstream.',
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID the Safe belongs to',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '11155111',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address, must be registered to the Space',
  })
  @ApiParam({
    name: 'root',
    type: 'string',
    description: 'The stored configuration root, a 32-byte hex',
  })
  @ApiOkResponse({ type: PolicyConfigurationRequestDto })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnprocessableEntityResponse({
    description: 'Invalid chain ID, Safe address or root',
  })
  @ApiForbiddenResponse({
    description:
      'Access forbidden - authentication missing or invalid, user is not a member of this space, or the Safe is not in it',
  })
  @ApiNotFoundResponse({
    description:
      'No configuration request is stored for this root, for this Safe in this Space',
  })
  @Get('requests/:root')
  public async getConfigurationRequest(
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Param('root', new ValidationPipe(PolicyConfigurationRootSchema)) root: Hex,
    @Auth() authPayload: AuthPayload,
  ): Promise<PolicyConfigurationRequestDto> {
    return await this.configurationRequestsService.get({
      spaceId,
      safe: { chainId, address: safeAddress },
      authPayload,
      root,
    });
  }

  @ApiOperation({
    summary: 'Delete a stored configuration request',
    description:
      'Deletes the configurations stored behind a root that nothing can still apply: never requested, its request transaction rejected or replaced, or expired or invalidated on-chain. The root is no longer listed until it is requested again.',
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID the Safe belongs to',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '11155111',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address, must be registered to the Space',
  })
  @ApiParam({
    name: 'root',
    type: 'string',
    description: 'The stored configuration root, a 32-byte hex',
  })
  @ApiNoContentResponse({ description: 'Configuration request deleted' })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnprocessableEntityResponse({
    description: 'Invalid chain ID, Safe address or root',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  @ApiForbiddenResponse({
    description:
      'Access forbidden - user is not a member of this space, or the Safe is not in it',
  })
  @ApiNotFoundResponse({
    description: 'No configuration request is stored for this root',
  })
  @ApiConflictResponse({
    type: PolicyConfigurationRequestErrorResponse,
    description:
      "The root is pending or applied on the policy guard (`ROOT_ON_CHAIN`), or requested by a transaction in the Safe's queue (`ROOT_QUEUED`)",
  })
  @Delete('requests/:root')
  @HttpCode(HttpStatus.NO_CONTENT)
  public async deleteConfigurationRequest(
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Param('root', new ValidationPipe(PolicyConfigurationRootSchema)) root: Hex,
    @Auth() authPayload: AuthPayload,
  ): Promise<void> {
    await this.configurationRequestsService.delete({
      spaceId,
      safe: { chainId, address: safeAddress },
      authPayload,
      root,
    });
  }
}
