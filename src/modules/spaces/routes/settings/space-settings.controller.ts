// SPDX-License-Identifier: FSL-1.1-MIT
import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import {
  SpaceSettingsDto,
  UpdateSpaceSettingsDto,
  UpdateSpaceSettingsSchema,
} from '#/modules/spaces/routes/settings/entities/space-settings.dto.entity';
import { SpaceSettingsService } from '#/modules/spaces/routes/settings/space-settings.service';
import { Auth } from '#/routes/common/auth/auth.decorator';
import { ElevationGuard } from '#/routes/common/auth/elevation.guard';
import { SpaceIdPipe } from '#/routes/common/pipes/space-id.pipe';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

const SPACE_ID_PARAM = {
  name: 'spaceId',
  type: 'string',
  description: 'Space UUID',
  example: '123e4567-e89b-12d3-a456-426614174000',
} as const;

@ApiTags('spaces')
@UseGuards(AuthGuard)
@Controller({ path: 'spaces', version: '1' })
export class SpaceSettingsController {
  public constructor(
    private readonly spaceSettingsService: SpaceSettingsService,
  ) {}

  @ApiOperation({
    summary: 'Get space settings',
    description:
      'Returns the settings of the space, with defaults for unset keys. ' +
      'Requires ACTIVE membership.',
  })
  @ApiParam(SPACE_ID_PARAM)
  @ApiOkResponse({ type: SpaceSettingsDto })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnauthorizedResponse({
    description: 'Authentication required - valid JWT token must be provided',
  })
  @ApiForbiddenResponse({ description: 'User is not a member of this space' })
  @ApiNotFoundResponse({ description: 'Space not found' })
  @Get(':spaceId/settings')
  public async get(
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Auth() authPayload: AuthPayload,
  ): Promise<SpaceSettingsDto> {
    return await this.spaceSettingsService.get({ spaceId, authPayload });
  }

  @ApiOperation({
    summary: 'Update space settings',
    description:
      'Merges the sent keys into the settings of the space and returns the ' +
      'result. Keys that are not sent keep their value. Admins only.',
  })
  @ApiParam(SPACE_ID_PARAM)
  @ApiBody({ type: UpdateSpaceSettingsDto })
  @ApiOkResponse({ type: SpaceSettingsDto })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnauthorizedResponse({
    description: 'Authentication required - valid JWT token must be provided',
  })
  @ApiForbiddenResponse({
    description: 'Elevation required, or user is not an admin of this space',
  })
  @ApiNotFoundResponse({ description: 'Space not found' })
  @ApiUnprocessableEntityResponse({
    description: 'Invalid body or unsupported currency',
  })
  @Patch(':spaceId/settings')
  @UseGuards(ElevationGuard)
  public async update(
    @Body(new ValidationPipe(UpdateSpaceSettingsSchema))
    body: UpdateSpaceSettingsDto,
    @Param('spaceId', SpaceIdPipe) spaceId: number,
    @Auth() authPayload: AuthPayload,
  ): Promise<SpaceSettingsDto> {
    return await this.spaceSettingsService.update({
      spaceId,
      authPayload,
      settings: body,
    });
  }
}
