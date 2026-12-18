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
import { TrialPlansRateLimitGuard } from '#/modules/billing/routes/guards/trial-plans-rate-limit.guard';

const cacheService = {
  increment: vi.fn(),
} as MockedObject<ICacheService>;
const loggingService = { warn: vi.fn() } as MockedObject<ILoggingService>;

describe('TrialPlansRateLimitGuard', () => {
  const route = '/v1/billing/trial-plans';
  const max = faker.number.int({ min: 2, max: 10 });
  const windowSeconds = faker.number.int({ min: 10, max: 60 });
  let guard: TrialPlansRateLimitGuard;

  function contextFor(ip: string): ExecutionContext {
    const request = { ip, method: 'GET', routeOptions: { url: route } };
    return {
      switchToHttp: () => ({ getRequest: () => request }),
    } as ExecutionContext;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    const config = new FakeConfigurationService();
    config.set('billing.trialPlans.rateLimit.max', max);
    config.set('billing.trialPlans.rateLimit.windowSeconds', windowSeconds);
    guard = new TrialPlansRateLimitGuard(config, cacheService, loggingService);
  });

  it('counts each client IP in its own budget', async () => {
    const ip = faker.internet.ipv4();
    const otherIp = faker.internet.ipv6();
    cacheService.increment.mockResolvedValue(1);

    await guard.canActivate(contextFor(ip));
    await guard.canActivate(contextFor(otherIp));

    expect(cacheService.increment).toHaveBeenNthCalledWith(
      1,
      CacheRouter.getRateLimitCacheKey(`${route}_GET_${ip}`),
      windowSeconds,
    );
    expect(cacheService.increment).toHaveBeenNthCalledWith(
      2,
      CacheRouter.getRateLimitCacheKey(`${route}_GET_${otherIp}`),
      windowSeconds,
    );
  });

  it('lets the request at the limit through', async () => {
    cacheService.increment.mockResolvedValue(max);

    await expect(
      guard.canActivate(contextFor(faker.internet.ipv4())),
    ).resolves.toBe(true);
  });

  it('rejects the request over the limit with 429', async () => {
    cacheService.increment.mockResolvedValue(max + 1);

    await expect(
      guard.canActivate(contextFor(faker.internet.ipv4())),
    ).rejects.toThrow(
      new HttpException('Rate limit reached', HttpStatus.TOO_MANY_REQUESTS),
    );
  });
});
