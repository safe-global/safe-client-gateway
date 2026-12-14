// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import { SiweApi } from '#/modules/siwe/datasources/siwe-api.service';

describe('SiweApiService', () => {
  let service: SiweApi;
  let fakeConfigurationService: FakeConfigurationService;
  let fakeCacheService: FakeCacheService;
  const nonceTtlInSeconds = faker.number.int();

  beforeEach(() => {
    vi.resetAllMocks();
    fakeConfigurationService = new FakeConfigurationService();
    fakeCacheService = new FakeCacheService();
    fakeConfigurationService.set('auth.nonceTtlSeconds', nonceTtlInSeconds);
    service = new SiweApi(fakeConfigurationService, fakeCacheService);
  });

  describe('storeNonce', () => {
    it('should stored the nonce', async () => {
      const nonce = faker.string.alphanumeric();

      await service.storeNonce(nonce);

      await expect(
        fakeCacheService.hGet(new CacheDir(`auth_nonce_${nonce}`, '')),
      ).resolves.toBe(nonce);
    });
  });

  describe('consumeNonce', () => {
    it('should consume a stored nonce', async () => {
      const nonce = faker.string.alphanumeric();
      await service.storeNonce(nonce);

      await expect(service.consumeNonce(nonce)).resolves.toBe(true);

      await expect(
        fakeCacheService.hGet(new CacheDir(`auth_nonce_${nonce}`, '')),
      ).resolves.toBeNull();
    });

    it('should not consume a nonce twice', async () => {
      const nonce = faker.string.alphanumeric();
      await service.storeNonce(nonce);

      await expect(service.consumeNonce(nonce)).resolves.toBe(true);
      await expect(service.consumeNonce(nonce)).resolves.toBe(false);
    });

    it('should not consume an unknown nonce', async () => {
      const nonce = faker.string.alphanumeric();

      await expect(service.consumeNonce(nonce)).resolves.toBe(false);

      // Nothing was deleted, so no invalidation marker was written either
      expect(fakeCacheService.keyCount()).toBe(0);
    });

    it('should let only one of concurrent consumers consume a nonce', async () => {
      const nonce = faker.string.alphanumeric();
      await service.storeNonce(nonce);

      const results = await Promise.all(
        Array.from({ length: faker.number.int({ min: 2, max: 5 }) }, () =>
          service.consumeNonce(nonce),
        ),
      );

      expect(results.filter(Boolean)).toHaveLength(1);
    });
  });
});
