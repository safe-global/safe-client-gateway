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
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { RateLimitGuard } from '#/routes/common/guards/rate-limit.guard';
import type { HttpRequest } from '#/routes/common/http/http-request.utils';

/**
 * Rate limit for sending Workspace invitations, per user: invites and
 * renewals each have their own budget. Runs after {@link AuthGuard}, which
 * sets the caller.
 */
@Injectable()
export class SpacesInviteRateLimitGuard extends RateLimitGuard {
  constructor(
    // Read only to build `rateLimits` below, never after construction.
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
    @Inject(CacheService) cacheService: ICacheService,
    @Inject(LoggingService) loggingService: ILoggingService,
  ) {
    const rateLimits = {
      max: configurationService.getOrThrow<number>(
        'spaces.rateLimit.invites.max',
      ),
      windowSeconds: configurationService.getOrThrow<number>(
        'spaces.rateLimit.invites.windowSeconds',
      ),
    };
    super(cacheService, loggingService, rateLimits);
  }

  protected override getClientKey(req: HttpRequest): string {
    const { sub } = new AuthPayload(
      req[AuthGuard.AUTH_PAYLOAD_REQUEST_PROPERTY],
    );
    return sub ?? req.ip;
  }
}
