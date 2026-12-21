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
} from '@nestjs/swagger';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { QuotaExceededExceptionFilter } from '#/modules/entitlements/domain/exception-filters/quota-exceeded.exception-filter';
import {
  CreateSpaceSafesDto,
  CreateSpaceSafesSchema,
} from '#/modules/spaces/routes/safes/entities/create-space-safe.dto.entity';
import { DeleteSpaceSafesDto } from '#/modules/spaces/routes/safes/entities/delete-space-safe.dto.entity';
import { GetSpaceSafeResponse } from '#/modules/spaces/routes/safes/entities/get-space-safe.dto.entity';
import { GetSpacesSafesResponse } from '#/modules/spaces/routes/safes/entities/get-spaces-safes.dto.entity';
import { SpaceSafesSchema } from '#/modules/spaces/routes/safes/entities/space-safe.dto.entity';
import { SpaceSafesService } from '#/modules/spaces/routes/safes/space-safes.service';
import { Auth } from '#/routes/common/auth/auth.decorator';
import { ElevationGuard } from '#/routes/common/auth/elevation.guard';
import { SpaceIdPipe } from '#/routes/common/pipes/space-id.pipe';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('spaces')
@Controller({
  path: 'spaces',
  version: '1',
})
@UseGuards(AuthGuard)
export class SpaceSafesController {
  public constructor(
    @Inject(SpaceSafesService)
    private readonly spaceSafesService: SpaceSafesService,
  ) {}

  @ApiOperation({
    summary: 'Add Safes to space',
    description:
      'Adds one or more Safe addresses to a space. This allows the space members to collectively manage these Safes.',
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID to add Safes to',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiBody({
    type: CreateSpaceSafesDto,
    description:
      'List of Safe addresses and their chain information to add to the space',
  })
  @ApiCreatedResponse({
    description: 'Safes added to space successfully',
  })
  @ApiBadRequestResponse({
    description: 'Invalid space identifier',
  })
  @ApiUnauthorizedResponse({
    description:
      'Authentication required or user unauthorized to modify this space',
  })
  @ApiNotFoundResponse({
    description: 'User or space not found',
  })
  @ApiForbiddenResponse({
    description:
      'Access forbidden - user lacks permission to add Safes to this space',
  })
  @ApiConflictResponse({
    description:
      'A Safe is already in the space, or a contact with one of the new addresses was saved by another request or appears more than once in the request',
  })
  @ApiResponse({
    status: HttpStatus.PAYMENT_REQUIRED,
    description:
      'The space is at its plan\'s Safe seat limit. The body carries `{ code: "QUOTA_EXCEEDED", feature, quota, used, resetsAt }`',
  })
  @Post(':spaceId/safes')
  @UseGuards(ElevationGuard)
  @UseFilters(QuotaExceededExceptionFilter)
  public async create(
    @Body(new ValidationPipe(CreateSpaceSafesSchema))
    body: CreateSpaceSafesDto,
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Auth() authPayload: AuthPayload,
  ): Promise<void> {
    return await this.spaceSafesService.create({
      spaceId,
      authPayload,
      payload: body.safes,
      addressBookItems: body.addressBookItems,
    });
  }

  @ApiOperation({
    summary: 'Get Safes of all spaces',
    description:
      'Retrieves the Safes of every space the user is an active member of, one entry per space with its Safes grouped by chain like the per-space endpoint. A space without Safes has an empty `safes` object.',
  })
  @ApiOkResponse({
    description: 'Safes of all spaces retrieved successfully',
    type: GetSpacesSafesResponse,
    isArray: true,
  })
  @ApiUnauthorizedResponse({
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    description: 'Access forbidden - missing or invalid authentication',
  })
  @Get('safes')
  public async getAll(
    @Auth() authPayload: AuthPayload,
  ): Promise<Array<GetSpacesSafesResponse>> {
    return await this.spaceSafesService.getAll(authPayload);
  }

  @ApiOperation({
    summary: 'Get space Safes',
    description:
      'Retrieves all Safes associated with a specific space, including their chain information and metadata.',
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID to get Safes for',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiOkResponse({
    description: 'Space Safes retrieved successfully',
    type: GetSpaceSafeResponse,
  })
  @ApiBadRequestResponse({
    description: 'Invalid space identifier',
  })
  @ApiUnauthorizedResponse({
    description:
      'Authentication required or user unauthorized to access this space',
  })
  @ApiNotFoundResponse({
    description: 'User or space not found',
  })
  @ApiForbiddenResponse({
    description: 'Access forbidden - user is not a member of this space',
  })
  @Get(':spaceId/safes')
  public async get(
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Auth() authPayload: AuthPayload,
  ): Promise<GetSpaceSafeResponse> {
    return await this.spaceSafesService.get(spaceId, authPayload);
  }

  @ApiOperation({
    summary: 'Remove Safes from space',
    description:
      'Removes one or more Safe addresses from a space. This stops the space from managing these Safes.',
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID to remove Safes from',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiBody({
    type: DeleteSpaceSafesDto,
    description:
      'List of Safe addresses and their chain information to remove from the space',
  })
  @ApiNoContentResponse({
    description: 'Safes removed from space successfully',
  })
  @ApiBadRequestResponse({
    description: 'Invalid space identifier',
  })
  @ApiUnauthorizedResponse({
    description:
      'Authentication required or user unauthorized to modify this space',
  })
  @ApiNotFoundResponse({
    description:
      'Space has no Safes, user not found, or specified Safes not found in space',
  })
  @ApiForbiddenResponse({
    description:
      'Access forbidden - user lacks permission to remove Safes from this space',
  })
  @Delete(':spaceId/safes')
  @UseGuards(ElevationGuard)
  @HttpCode(204)
  public async delete(
    @Body(new ValidationPipe(SpaceSafesSchema))
    body: DeleteSpaceSafesDto,
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Auth() authPayload: AuthPayload,
  ): Promise<void> {
    return await this.spaceSafesService.delete({
      authPayload,
      payload: body.safes,
      spaceId,
    });
  }
}
