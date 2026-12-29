// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  Controller,
  Delete,
  type INestApplication,
  Inject,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  createTestApplication,
  initTestApplication,
} from '#/__tests__/test-app.provider';
import { ConfigurationModule } from '#/config/configuration.module';
import configuration from '#/config/entities/__tests__/configuration';
import { CacheModule } from '#/datasources/cache/cache.module';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { TestLoggingModule } from '#/logging/__tests__/test.logging.module';

describe('CacheModule', () => {
  const key = faker.string.uuid();
  const shutdownKey = faker.string.uuid();
  let deletedAtShutdown: number | undefined;
  const requestStarted = Promise.withResolvers<void>();
  const shutdownStarted = Promise.withResolvers<void>();

  @Controller()
  class SlowController implements OnModuleDestroy, OnApplicationShutdown {
    constructor(
      @Inject(CacheService) private readonly cacheService: ICacheService,
    ) {}

    public onModuleDestroy(): void {
      shutdownStarted.resolve();
    }

    public async onApplicationShutdown(): Promise<void> {
      deletedAtShutdown = await this.cacheService.deleteByKey(shutdownKey);
    }

    @Delete()
    public async clear(): Promise<number> {
      requestStarted.resolve();
      await shutdownStarted.promise;
      // After every `onModuleDestroy`
      await new Promise((resolve) => setTimeout(resolve, 100));
      return this.cacheService.deleteByKey(key);
    }
  }

  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigurationModule.register(configuration),
        TestLoggingModule,
        CacheModule,
      ],
      controllers: [SlowController],
    }).compile();
    app = createTestApplication(module);
    await initTestApplication(app);
    await app.listen(0, '127.0.0.1');
  });

  it('should still clear the cache for a request that is running when the app stops', async () => {
    const response = request(app.getHttpServer())
      .delete('/')
      .then(({ status }) => status);
    await requestStarted.promise;

    await app.close();

    await expect(response).resolves.toBe(200);
    // Other modules can still use the cache in their own shutdown hook
    expect(deletedAtShutdown).toBe(0);
  });
});
