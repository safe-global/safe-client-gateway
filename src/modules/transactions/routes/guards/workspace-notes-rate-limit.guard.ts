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
 * Limits Workspace proposals, with or without a note, and note deletions.
 * Like every {@link RateLimitGuard}, it counts per client IP and per route,
 * so proposals and deletions each have their own budget.
 */
@Injectable()
export class WorkspaceNotesRateLimitGuard extends RateLimitGuard {
  constructor(
    @Inject(IConfigurationService)
    readonly configurationService: IConfigurationService,
    @Inject(CacheService) cacheService: ICacheService,
    @Inject(LoggingService) loggingService: ILoggingService,
  ) {
    const rateLimits = {
      max: configurationService.getOrThrow<number>(
        'spaces.rateLimit.transactionNotes.max',
      ),
      windowSeconds: configurationService.getOrThrow<number>(
        'spaces.rateLimit.transactionNotes.windowSeconds',
      ),
    };
    super(cacheService, loggingService, rateLimits);
  }
}
