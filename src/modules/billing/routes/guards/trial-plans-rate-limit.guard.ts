// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { RateLimitGuard } from '#/routes/common/guards/rate-limit.guard';

/**
 * Per-IP bound for the public trial plans route. It needs no sign-in, so
 * anyone can call it, and each cache miss reaches the billing service.
 */
@Injectable()
export class TrialPlansRateLimitGuard extends RateLimitGuard {
  constructor(
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
    @Inject(CacheService) cacheService: ICacheService,
    @Inject(LoggingService) loggingService: ILoggingService,
  ) {
    const rateLimits = {
      max: configurationService.getOrThrow<number>(
        'billing.trialPlans.rateLimit.max',
      ),
      windowSeconds: configurationService.getOrThrow<number>(
        'billing.trialPlans.rateLimit.windowSeconds',
      ),
    };
    super(cacheService, loggingService, rateLimits);
  }
}
