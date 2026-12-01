// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { ICommunityRepository } from '#/modules/community/domain/community.repository.interface';
import type { Eligibility } from '#/modules/community/routes/entities/eligibility.entity';
import type { EligibilityRequest } from '#/modules/community/routes/entities/eligibility-request.entity';

@Injectable()
export class CommunityService {
  constructor(
    @Inject(ICommunityRepository)
    private readonly communityRepository: ICommunityRepository,
  ) {}

  checkEligibility(
    eligibilityRequest: EligibilityRequest,
  ): Promise<Eligibility> {
    return this.communityRepository.checkEligibility(eligibilityRequest);
  }
}
