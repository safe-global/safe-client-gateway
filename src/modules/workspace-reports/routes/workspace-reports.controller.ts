// SPDX-License-Identifier: FSL-1.1-MIT
import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { SpaceReport } from '#/modules/workspace-reports/routes/entities/workspace-report.dto.entity';
import { WorkspaceReportsService } from '#/modules/workspace-reports/routes/workspace-reports.service';
import { Auth } from '#/routes/common/auth/auth.decorator';
import { SpaceIdPipe } from '#/routes/common/pipes/space-id.pipe';

/**
 * Named `Spaces…` so the operation ID starts with `spaces` and the web client
 * generates it with the other Workspace endpoints.
 */
@ApiTags('spaces')
@Controller({ path: 'spaces', version: '1' })
export class SpacesReportsController {
  constructor(private readonly service: WorkspaceReportsService) {}

  @ApiOperation({
    summary: 'Get the Workspace report for now',
    description:
      'What every Safe of the Workspace holds right now, in USD: tokens and DeFi positions from the cached Zerion portfolio on Zerion chains, token balances from the Transaction Service elsewhere. One entry per Safe and chain, testnets excluded. A Safe that cannot be read is returned as unavailable and counts in no total.',
  })
  @ApiParam({
    name: 'spaceId',
    type: 'string',
    description: 'Space UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiOkResponse({ type: SpaceReport })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiForbiddenResponse({
    description: 'Not authenticated, or not an active member of this Workspace',
  })
  @ApiNotFoundResponse({ description: 'Space not found' })
  @Get('/:spaceId/reports/now')
  @UseGuards(AuthGuard)
  public async getNow(
    @Auth() authPayload: AuthPayload,
    @Param('spaceId', SpaceIdPipe) spaceId: number,
  ): Promise<SpaceReport> {
    return await this.service.getNow(authPayload, spaceId);
  }
}
