// SPDX-License-Identifier: FSL-1.1-MIT
import { Controller, Get, Param, UseFilters, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { NoActiveSubscriptionExceptionFilter } from '#/modules/entitlements/domain/exception-filters/no-active-subscription.exception-filter';
import {
  type ReportPeriod,
  ReportPeriodSchema,
} from '#/modules/reports/domain/entities/report-period.entity';
import {
  FORBIDDEN,
  PERIOD_PARAM,
  SPACE_ID_PARAM,
  TOO_MANY_REQUESTS,
} from '#/modules/reports/routes/constants';
import {
  ReportDto,
  ReportStatementDto,
  ReportsDto,
} from '#/modules/reports/routes/entities/report.dto.entity';
import { ReportsRateLimitGuard } from '#/modules/reports/routes/guards/reports-rate-limit.guard';
import { ReportsService } from '#/modules/reports/routes/reports.service';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import { Auth } from '#/routes/common/auth/auth.decorator';
import { SpaceIdPipe } from '#/routes/common/pipes/space-id.pipe';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('spaces')
@UseGuards(AuthGuard, ReportsRateLimitGuard)
@UseFilters(NoActiveSubscriptionExceptionFilter)
@Controller({ path: 'spaces', version: '1' })
export class ReportsController {
  public constructor(private readonly reportsService: ReportsService) {}

  @ApiOperation({
    summary: 'Get the reports of a workspace',
    description:
      'Returns the live total and the newest month ends, newest first, each ' +
      'with its change against the period before. Requires ACTIVE ' +
      'membership and an active or trialing subscription.',
  })
  @ApiParam(SPACE_ID_PARAM)
  @ApiOkResponse({ type: ReportsDto })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  @ApiForbiddenResponse(FORBIDDEN)
  @ApiTooManyRequestsResponse(TOO_MANY_REQUESTS)
  @Get(':spaceId/reports')
  public async getReports(
    @Param('spaceId', SpaceIdPipe) spaceId: Space['id'],
    @Auth() authPayload: AuthPayload,
  ): Promise<ReportsDto> {
    return await this.reportsService.getReports({ spaceId, authPayload });
  }

  @ApiOperation({
    summary: 'Get a report of a workspace',
    description:
      'Returns the totals of the period by Safe, by network and by asset, ' +
      'with the changes against the period before: the month before, or ' +
      'the newest complete month end for `now`. The changes are null unless ' +
      'both periods are complete and in the same currency. A Safe of the ' +
      'period before that left the workspace is listed as `removed`, at 0.',
  })
  @ApiParam(SPACE_ID_PARAM)
  @ApiParam(PERIOD_PARAM)
  @ApiOkResponse({ type: ReportDto })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  @ApiForbiddenResponse(FORBIDDEN)
  @ApiTooManyRequestsResponse(TOO_MANY_REQUESTS)
  @ApiNotFoundResponse({ description: 'No report for this period' })
  @ApiUnprocessableEntityResponse({ description: 'Malformed period' })
  @Get(':spaceId/reports/:period')
  public async getReport(
    @Param('spaceId', SpaceIdPipe) spaceId: Space['id'],
    @Param('period', new ValidationPipe(ReportPeriodSchema))
    period: ReportPeriod,
    @Auth() authPayload: AuthPayload,
  ): Promise<ReportDto> {
    return await this.reportsService.getReport({
      spaceId,
      period,
      authPayload,
    });
  }

  @ApiOperation({
    summary: 'Get the balance statement of a workspace',
    description:
      'Returns every holding of the period, grouped by Safe, with quantity, ' +
      'price and value. A Safe that was not fetched has no holdings.',
  })
  @ApiParam(SPACE_ID_PARAM)
  @ApiParam(PERIOD_PARAM)
  @ApiOkResponse({ type: ReportStatementDto })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  @ApiForbiddenResponse(FORBIDDEN)
  @ApiTooManyRequestsResponse(TOO_MANY_REQUESTS)
  @ApiNotFoundResponse({ description: 'No report for this period' })
  @ApiUnprocessableEntityResponse({ description: 'Malformed period' })
  @Get(':spaceId/reports/:period/statement')
  public async getStatement(
    @Param('spaceId', SpaceIdPipe) spaceId: Space['id'],
    @Param('period', new ValidationPipe(ReportPeriodSchema))
    period: ReportPeriod,
    @Auth() authPayload: AuthPayload,
  ): Promise<ReportStatementDto> {
    return await this.reportsService.getStatement({
      spaceId,
      period,
      authPayload,
    });
  }
}
