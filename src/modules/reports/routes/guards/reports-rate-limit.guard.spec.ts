// SPDX-License-Identifier: FSL-1.1-MIT
import { randomUUID } from 'node:crypto';
import { faker } from '@faker-js/faker';
import { BadRequestException, type ExecutionContext } from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import type { ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { ReportsRateLimitGuard } from '#/modules/reports/routes/guards/reports-rate-limit.guard';
import { INVALID_SPACE_IDENTIFIER_MESSAGE } from '#/routes/common/pipes/space-id.pipe';

const cacheService = {
  increment: vi.fn(),
} as MockedObject<ICacheService>;
const loggingService = { warn: vi.fn() } as MockedObject<ILoggingService>;

describe('ReportsRateLimitGuard', () => {
  const ip = faker.internet.ipv4();
  const authPayload = siweAuthPayloadDtoBuilder().build();
  const windowSeconds = faker.number.int({ min: 10, max: 60 });
  let guard: ReportsRateLimitGuard;

  function contextFor(spaceId: string): ExecutionContext {
    const request = {
      ip,
      method: 'GET',
      routeOptions: { url: '/v1/spaces/:spaceId/reports' },
      params: { spaceId },
      [AuthGuard.AUTH_PAYLOAD_REQUEST_PROPERTY]: authPayload,
    };
    return {
      switchToHttp: () => ({ getRequest: () => request }),
    } as ExecutionContext;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    cacheService.increment.mockResolvedValue(1);
    const config = new FakeConfigurationService();
    config.set('reports.rateLimit.max', faker.number.int({ min: 2, max: 10 }));
    config.set('reports.rateLimit.windowSeconds', windowSeconds);
    guard = new ReportsRateLimitGuard(config, cacheService, loggingService);
  });

  it('counts the case variants of one Workspace UUID in one budget', async () => {
    const spaceId = randomUUID();

    await guard.canActivate(contextFor(spaceId));
    await guard.canActivate(contextFor(spaceId.toUpperCase()));

    const key = CacheRouter.getRateLimitCacheKey(
      `/v1/spaces/:spaceId/reports_GET_${spaceId}_${authPayload.sub}`,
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

  it.each(['not-a-uuid', `${randomUUID()}0`])(
    'rejects the Workspace %s with 400 before writing a key',
    async (spaceId) => {
      await expect(guard.canActivate(contextFor(spaceId))).rejects.toThrow(
        new BadRequestException(INVALID_SPACE_IDENTIFIER_MESSAGE),
      );
      expect(cacheService.increment).not.toHaveBeenCalled();
    },
  );
});
