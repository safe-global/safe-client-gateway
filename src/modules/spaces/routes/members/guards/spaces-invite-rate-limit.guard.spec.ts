// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  type ExecutionContext,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import type { ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import type { AuthPayloadDto } from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { SpacesInviteRateLimitGuard } from '#/modules/spaces/routes/members/guards/spaces-invite-rate-limit.guard';

const INVITE_ROUTE = '/v1/spaces/:spaceId/members/invite';

const cacheService = {
  increment: vi.fn(),
} as MockedObject<ICacheService>;
const loggingService = { warn: vi.fn() } as MockedObject<ILoggingService>;

describe('SpacesInviteRateLimitGuard', () => {
  let max: number;
  let windowSeconds: number;
  let guard: SpacesInviteRateLimitGuard;

  function contextFor(args: {
    ip: string;
    authPayload?: AuthPayloadDto;
  }): ExecutionContext {
    const request = {
      ip: args.ip,
      method: 'POST',
      routeOptions: { url: INVITE_ROUTE },
      [AuthGuard.AUTH_PAYLOAD_REQUEST_PROPERTY]: args.authPayload,
    };
    return {
      switchToHttp: () => ({ getRequest: () => request }),
    } as ExecutionContext;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    max = faker.number.int({ min: 2, max: 10 });
    windowSeconds = faker.number.int({ min: 10, max: 600 });
    const config = new FakeConfigurationService();
    config.set('spaces.rateLimit.invites.max', max);
    config.set('spaces.rateLimit.invites.windowSeconds', windowSeconds);
    guard = new SpacesInviteRateLimitGuard(
      config,
      cacheService,
      loggingService,
    );
  });

  it('should count requests of one user from any address in one budget', async () => {
    const authPayload = siweAuthPayloadDtoBuilder().build();
    cacheService.increment.mockResolvedValue(1);

    await guard.canActivate(
      contextFor({ ip: faker.internet.ipv4(), authPayload }),
    );
    await guard.canActivate(
      contextFor({ ip: faker.internet.ipv4(), authPayload }),
    );

    const key = CacheRouter.getRateLimitCacheKey(
      `${INVITE_ROUTE}_POST_${authPayload.sub}`,
    );
    expect(cacheService.increment).toHaveBeenNthCalledWith(
      1,
      key,
      windowSeconds,
    );
    expect(cacheService.increment).toHaveBeenNthCalledWith(
      2,
      key,
      windowSeconds,
    );
  });

  it('should reject a user over the limit with 429', async () => {
    cacheService.increment.mockResolvedValue(max + 1);

    await expect(
      guard.canActivate(
        contextFor({
          ip: faker.internet.ipv4(),
          authPayload: siweAuthPayloadDtoBuilder().build(),
        }),
      ),
    ).rejects.toThrow(
      new HttpException('Rate limit reached', HttpStatus.TOO_MANY_REQUESTS),
    );
  });

  it('should count by address when no user is signed in', async () => {
    const ip = faker.internet.ipv4();
    cacheService.increment.mockResolvedValue(1);

    await guard.canActivate(contextFor({ ip }));

    expect(cacheService.increment).toHaveBeenCalledWith(
      CacheRouter.getRateLimitCacheKey(`${INVITE_ROUTE}_POST_${ip}`),
      windowSeconds,
    );
  });
});
