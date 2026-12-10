// SPDX-License-Identifier: FSL-1.1-MIT
import {
  Body,
  Controller,
  Delete,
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
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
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
    summary: 'Store the configurations of a configuration request or setup',
    description:
      "Stores the `Configuration[]` behind a `requestConfiguration(root)`, which publishes only the hash on-chain, so that the configurations a later `applyConfiguration` needs survive the delay, or behind a setup's `configureImmediately(configurations)`, so the setup is listed with its rules. Call it after proposing the Safe transaction. The transaction must be this Safe's and, directly or one level inside an official MultiSend batch, call either `requestConfiguration(root)` on the Safe's policy guard, or `configureImmediately(configurations)` on a known policy guard of the chain, enabled on the Safe or not (a setup usually enables it in the same batch); the root is recomputed from the posted configurations and must match. It is either queued, and confirmed by a current owner or proposed by a proposer whose delegator is one, or executed and confirmed by a current owner: a request with the root still requested on-chain and neither applied, invalidated nor expired, a setup successfully. Idempotent: storing the same transaction and root again is a no-op.",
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
      "Invalid chain ID, Safe address or body, the chain has no policy engine, a policy is neither a known policy contract on the chain nor the zero address, the Safe transaction is unknown for this Safe, can no longer be executed, or calls neither `requestConfiguration(root)` on the Safe's policy guard nor `configureImmediately` of the configurations on a known policy guard, an executed request's root is not pending on the policy guard, an executed setup failed, or it is neither confirmed by a current owner nor, while queued, proposed by a proposer of one. A rejected Safe transaction carries a `code`; `TRANSACTION_UNKNOWN` and `ROOT_NOT_PENDING` can clear once the indexers see the transaction, so clients may retry them.",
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
    summary: 'Delete a stored configuration request',
    description:
      'Deletes the configurations stored behind a root, in any state. A root already requested on-chain stays there until invalidated.',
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
