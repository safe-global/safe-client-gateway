// SPDX-License-Identifier: FSL-1.1-MIT
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { EligibilityRequestSchema } from '#/modules/community/domain/entities/eligibility-request.entity';
import { CommunityService } from '#/modules/community/routes/community.service';
import { Eligibility } from '#/modules/community/routes/entities/eligibility.entity';
import { EligibilityRequest } from '#/modules/community/routes/entities/eligibility-request.entity';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('community')
@Controller({
  path: 'community',
  version: '1',
})
export class CommunityController {
  constructor(private readonly communityService: CommunityService) {}

  @ApiOkResponse({ type: Eligibility })
  @ApiBody({ type: EligibilityRequest })
  @HttpCode(200)
  @Post('/eligibility')
  checkEligibility(
    @Body(new ValidationPipe(EligibilityRequestSchema))
    eligibilityRequest: EligibilityRequest,
  ): Promise<Eligibility> {
    return this.communityService.checkEligibility(eligibilityRequest);
  }
}
