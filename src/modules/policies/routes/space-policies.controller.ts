// SPDX-License-Identifier: FSL-1.1-MIT
import {
  Controller,
  Get,
  Inject,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import type { PendingPolicy } from '#/modules/policies/domain/entities/pending-policy.entity';
import { PolicyType } from '#/modules/policies/domain/entities/policy-type.entity';
import { ConfigurationRequestDto } from '#/modules/policies/routes/entities/configuration-request.dto.entity';
import { ConfigurationRequestsUsageDto } from '#/modules/policies/routes/entities/configuration-requests-usage.dto.entity';
import {
  PendingDelayedGuardPoliciesDto,
  PendingGuardInstallationDto,
  PendingGuardPoliciesCancellationDto,
  PendingImmediateGuardPoliciesDto,
  PendingPolicyDto,
  PendingPolicySchema,
} from '#/modules/policies/routes/entities/pending-policy.dto.entity';
import { ActivePolicyDto } from '#/modules/policies/routes/entities/policy.dto.entity';
import {
  type PolicyTypes,
  PolicyTypesSchema,
} from '#/modules/policies/routes/entities/schemas/policy-types.schema';
import { PoliciesService } from '#/modules/policies/routes/policies.service';
import { PolicyConfigurationRequestsService } from '#/modules/policies/routes/policy-configuration-requests.service';
import { Auth } from '#/routes/common/auth/auth.decorator';
import { SpaceIdPipe } from '#/routes/common/pipes/space-id.pipe';
import { BooleanStringSchema } from '#/validation/entities/schemas/boolean-string.schema';
import {
  type Caip10Addresses,
  Caip10AddressesSchema,
} from '#/validation/entities/schemas/caip-10-addresses.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

/**
 * Policies across every Safe of a Space.
 *
 * The Policies page renders all of them at once, so this exists to keep the
 * request count from growing with the size of the Space: one indexer read covers
 * every Safe, on every chain.
 */
@ApiTags('spaces')
@Controller({
  path: 'spaces/:spaceId/policies',
  version: '1',
})
@UseGuards(AuthGuard)
export class SpacePoliciesController {
  public constructor(
    @Inject(PoliciesService)
    private readonly policiesService: PoliciesService,
    @Inject(PolicyConfigurationRequestsService)
    private readonly configurationRequestsService: PolicyConfigurationRequestsService,
  ) {}

  @ApiOperation({
    summary: 'Get the active policies on Safes in a Space',
    description:
      'Returns the policies of every Safe in the Space. A Safe whose enabled modules and guards could not be read is omitted from the spending-limit and guard-enforced policies; a Safe whose delegates could not be read is omitted from the proposer policies.',
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiQuery({
    name: 'safes',
    type: String,
    required: false,
    description:
      "Narrow the read to a subset of the Space's Safes, comma-separated as `{chainId}:{safeAddress}`",
    example: '11155111:0x0000000000000000000000000000000000000000',
  })
  @ApiQuery({
    name: 'types',
    required: true,
    isArray: true,
    enum: Object.values(PolicyType),
    description: 'The policy types to report, comma-separated.',
    example: 'spending-limit,proposer',
  })
  @ApiOkResponse({ type: ActivePolicyDto, isArray: true })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnprocessableEntityResponse({
    description:
      'Invalid CAIP-10 address, a Safe outside this space, or a missing or unknown policy type',
  })
  @ApiForbiddenResponse({
    description:
      'Access forbidden - authentication missing or invalid, or user is not a member of this space',
  })
  @ApiServiceUnavailableResponse({
    description: 'The policy api is unavailable',
  })
  @Get('active')
  public async getActivePolicies(
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Auth() authPayload: AuthPayload,
    @Query('types', new ValidationPipe(PolicyTypesSchema))
    types: PolicyTypes,
    @Query('safes', new ValidationPipe(Caip10AddressesSchema.optional()))
    safes?: Caip10Addresses,
  ): Promise<Array<ActivePolicyDto>> {
    return await this.policiesService.getSpaceActivePolicies({
      spaceId,
      safes,
      types,
      authPayload,
    });
  }

  @ApiOperation({
    summary: 'Get the pending policy changes on Safes in a Space',
    description:
      'Returns the pending policy changes of every Safe in the Space. Queued calls are detected only when made directly or one level inside a MultiSend batch, and only against known AllowanceModule and SafePolicyGuard deployments - a change made through a nested MultiSend, a custom batching contract, or a Safe module bypassing the owner queue is not detected.',
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiQuery({
    name: 'safes',
    required: false,
    description:
      "Narrow the read to a subset of the Space's Safes, comma-separated as `{chainId}:{safeAddress}`",
    example: '11155111:0x0000000000000000000000000000000000000000',
  })
  @ApiQuery({
    name: 'types',
    required: true,
    isArray: true,
    enum: Object.values(PolicyType),
    description:
      'The policy types to report, comma-separated. `spending-limit` returns queued AllowanceModule changes. A guard type (`allow`, `deny`, `cosigner`, `erc20-transfer`, `multisend`, `native-transfer`) returns the delayed `SafePolicyGuard` configurations that may set a policy of that type, each followed by its queued cancel if there is one. `proposer` and `recovery` return none.',
    example: 'spending-limit',
  })
  @ApiQuery({
    name: 'include_guard_installation',
    required: false,
    type: Boolean,
    default: false,
    description:
      'Also report the queued `setGuard` and `setModuleGuard` calls that install, replace or remove a `SafePolicyGuard` on each Safe, as `guard-installation` items.',
    example: true,
  })
  @ApiExtraModels(
    PendingPolicyDto,
    PendingGuardInstallationDto,
    PendingImmediateGuardPoliciesDto,
    PendingDelayedGuardPoliciesDto,
    PendingGuardPoliciesCancellationDto,
  )
  @ApiOkResponse({ schema: { type: 'array', items: PendingPolicySchema } })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnprocessableEntityResponse({
    description:
      'Invalid CAIP-10 address, a Safe outside this space, a missing or unknown policy type, or an `include_guard_installation` value other than `true` or `false`',
  })
  @ApiForbiddenResponse({
    description:
      'Access forbidden - authentication missing or invalid, or user is not a member of this space',
  })
  @ApiServiceUnavailableResponse({
    description: 'The policy api is unavailable',
  })
  @Get('pending')
  public async getPendingPolicies(
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Auth() authPayload: AuthPayload,
    @Query('types', new ValidationPipe(PolicyTypesSchema))
    types: PolicyTypes,
    @Query('safes', new ValidationPipe(Caip10AddressesSchema.optional()))
    safes?: Caip10Addresses,
    @Query(
      'include_guard_installation',
      new ValidationPipe(BooleanStringSchema.optional()),
    )
    includeGuardInstallation?: boolean,
  ): Promise<Array<PendingPolicy>> {
    return await this.policiesService.getSpacePendingPolicies({
      spaceId,
      safes,
      types,
      includeGuardInstallation,
      authPayload,
    });
  }

  @ApiOperation({
    summary:
      'Get how many configuration requests a Space stores, and its limit',
    description:
      'Counts every stored policy configuration request of the Space, across all its Safes and statuses. Storing another is refused once `stored` reaches `limit`, so a client can refuse the change before it is signed.',
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiOkResponse({ type: ConfigurationRequestsUsageDto })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiForbiddenResponse({
    description:
      'Access forbidden - authentication missing or invalid, or user is not a member of this space',
  })
  @Get('requests/usage')
  public async getConfigurationRequestsUsage(
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Auth() authPayload: AuthPayload,
  ): Promise<ConfigurationRequestsUsageDto> {
    return await this.configurationRequestsService.getUsage({
      spaceId,
      authPayload,
    });
  }

  @ApiOperation({
    summary: 'Get the configuration requests of Safes in a Space',
    description:
      'Returns one item per stored configuration request of every Safe in the Space, with its status and its linked Safe transactions: its own, and the `applyConfiguration` and `invalidateRoot` calls of its root. A request whose Safe transaction neither the Queue Service nor the Transaction Service holds is omitted, as is every request of a Safe whose transactions could not be read. Requests stored before they were tied to a Safe transaction are not reported. Queued apply and cancel calls are detected only when made directly or one level inside a MultiSend batch, against a known SafePolicyGuard. An executed apply or cancel shows only once indexed. Empty while guard policies are disabled.',
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiQuery({
    name: 'safes',
    type: String,
    required: false,
    description:
      "Narrow the read to a subset of the Space's Safes, comma-separated as `{chainId}:{safeAddress}`",
    example: '11155111:0x0000000000000000000000000000000000000000',
  })
  @ApiOkResponse({ type: ConfigurationRequestDto, isArray: true })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnprocessableEntityResponse({
    description: 'Invalid CAIP-10 address, or a Safe outside this space',
  })
  @ApiForbiddenResponse({
    description:
      'Access forbidden - authentication missing or invalid, or user is not a member of this space',
  })
  @Get('requests')
  public async getConfigurationRequests(
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Auth() authPayload: AuthPayload,
    @Query('safes', new ValidationPipe(Caip10AddressesSchema.optional()))
    safes?: Caip10Addresses,
  ): Promise<Array<ConfigurationRequestDto>> {
    return await this.policiesService.getSpaceConfigurationRequests({
      spaceId,
      safes,
      authPayload,
    });
  }
}
