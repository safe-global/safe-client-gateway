// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { IIdentityApi } from '#/domain/interfaces/identity-api.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { ICommunityRepository } from '#/modules/community/domain/community.repository.interface';
import type { Eligibility } from '#/modules/community/domain/entities/eligibility.entity';
import type { EligibilityRequest } from '#/modules/community/domain/entities/eligibility-request.entity';

@Injectable()
export class CommunityRepository implements ICommunityRepository {
  constructor(
    @Inject(IIdentityApi)
    private readonly identityApi: IIdentityApi,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {}

  async checkEligibility(
    eligibilityRequest: EligibilityRequest,
  ): Promise<Eligibility> {
    try {
      return await this.identityApi.checkEligibility(eligibilityRequest);
    } catch (err) {
      this.loggingService.error(`Error checking eligibility: ${asError(err)}`);
      return {
        requestId: eligibilityRequest.requestId,
        isAllowed: false,
        isVpn: false,
      };
    }
  }
}
