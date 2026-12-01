// SPDX-License-Identifier: FSL-1.1-MIT
import type { Eligibility } from '#/modules/community/domain/entities/eligibility.entity';
import type { EligibilityRequest } from '#/modules/community/domain/entities/eligibility-request.entity';

export const ICommunityRepository = Symbol('ICommunityRepository');

export interface ICommunityRepository {
  checkEligibility(
    eligibilityRequest: EligibilityRequest,
  ): Promise<Eligibility>;
}
