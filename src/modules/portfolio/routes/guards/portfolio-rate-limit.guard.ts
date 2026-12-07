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
 * Rate limit for reading a portfolio. Each new address is a paid Zerion call on
 * a key the shared Zerion budget does not cover, so a client cannot crawl it.
 */
@Injectable()
export class PortfolioRateLimitGuard extends RateLimitGuard {
  constructor(
    // Read only to build `rateLimits` below, never after construction.
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
    @Inject(CacheService) cacheService: ICacheService,
    @Inject(LoggingService) loggingService: ILoggingService,
  ) {
    const rateLimits = {
      max: configurationService.getOrThrow<number>('portfolio.rateLimit.max'),
      windowSeconds: configurationService.getOrThrow<number>(
        'portfolio.rateLimit.windowSeconds',
      ),
    };
    super(cacheService, loggingService, rateLimits);
  }
}
