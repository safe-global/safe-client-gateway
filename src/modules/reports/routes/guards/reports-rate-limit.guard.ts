// SPDX-License-Identifier: FSL-1.1-MIT
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { IConfigurationService } from '#/config/configuration.service.interface';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { UUID_REGEX } from '#/domain/common/constants';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { RateLimitGuard } from '#/routes/common/guards/rate-limit.guard';
import type { HttpRequest } from '#/routes/common/http/http-request.utils';
import { INVALID_SPACE_IDENTIFIER_MESSAGE } from '#/routes/common/pipes/space-id.pipe';

const SpaceParamsSchema = z.object({ spaceId: z.string().regex(UUID_REGEX) });

/**
 * Rate limit for the Reports routes, per Workspace and user. Opening `now`
 * reads every Safe of the Workspace from Zerion, so a budget per IP alone
 * would let one user drain the Zerion quota from many addresses. Runs after
 * {@link AuthGuard}, which sets the caller.
 */
@Injectable()
export class ReportsRateLimitGuard extends RateLimitGuard {
  constructor(
    // Read only to build `rateLimits` below, never after construction.
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
    @Inject(CacheService) cacheService: ICacheService,
    @Inject(LoggingService) loggingService: ILoggingService,
  ) {
    const rateLimits = {
      max: configurationService.getOrThrow<number>('reports.rateLimit.max'),
      windowSeconds: configurationService.getOrThrow<number>(
        'reports.rateLimit.windowSeconds',
      ),
    };
    super(cacheService, loggingService, rateLimits);
  }

  /**
   * One budget per Workspace and user, whatever the case of the Workspace
   * UUID in the path.
   *
   * @throws {BadRequestException} when the path holds no Workspace UUID,
   *   before any rate limit key is written
   */
  protected override getClientKey(req: HttpRequest): string {
    const { success, data } = SpaceParamsSchema.safeParse(req.params);
    if (!success) {
      throw new BadRequestException(INVALID_SPACE_IDENTIFIER_MESSAGE);
    }
    const { sub } = new AuthPayload(
      req[AuthGuard.AUTH_PAYLOAD_REQUEST_PROPERTY],
    );
    return `${data.spaceId.toLowerCase()}_${sub ?? req.ip}`;
  }
}
