// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import type { CacheFirstDataSource } from '#/datasources/cache/cache.first.data.source';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import { MoralisApi } from '#/modules/token-approvals/datasources/moralis-api.service';
import { walletApprovalsPageBuilder } from '#/modules/token-approvals/domain/entities/__tests__/wallet-approval.builder';
import { rawify } from '#/validation/entities/raw.entity';

const mockDataSource = vi.mocked({
  get: vi.fn(),
} as MockedObject<CacheFirstDataSource>);

const mockCacheService = vi.mocked({
  deleteByKey: vi.fn(),
} as MockedObject<ICacheService>);

describe('MoralisApi', () => {
  const baseUri = faker.internet.url({ appendSlash: false });
  const apiKey = faker.string.alphanumeric({ length: 32 });
  const chainId = faker.string.numeric({ length: 5 });
  const chainName = faker.word.noun();
  const pageSize = faker.number.int({ min: 1, max: 100 });
  const timeoutMilliseconds = faker.number.int({ min: 100, max: 2_000 });
  const expireTimeSeconds = faker.number.int({ min: 1, max: 600 });
  const notFoundExpireTimeSeconds = faker.number.int({ min: 1, max: 600 });

  function buildApi(args?: { apiKey?: string }): MoralisApi {
    const fakeConfigurationService = new FakeConfigurationService();
    if (args?.apiKey) {
      fakeConfigurationService.set(
        'tokenApprovals.moralis.apiKey',
        args.apiKey,
      );
    }
    fakeConfigurationService.set('tokenApprovals.moralis.baseUri', baseUri);
    fakeConfigurationService.set('tokenApprovals.moralis.chains', {
      [chainId]: chainName,
    });
    fakeConfigurationService.set('tokenApprovals.moralis.pageSize', pageSize);
    fakeConfigurationService.set(
      'expirationTimeInSeconds.tokenApprovals',
      expireTimeSeconds,
    );
    fakeConfigurationService.set(
      'expirationTimeInSeconds.notFound.default',
      notFoundExpireTimeSeconds,
    );
    return new MoralisApi(
      fakeConfigurationService,
      mockCacheService,
      mockDataSource,
    );
  }

  describe('isSupportedChain', () => {
    it('should support a configured chain', () => {
      expect(buildApi().isSupportedChain(chainId)).toBe(true);
    });

    it('should not support any other chain', () => {
      const otherChainId = faker.string.numeric({ length: 6 });

      expect(buildApi().isSupportedChain(otherChainId)).toBe(false);
    });

    it('should not treat inherited object keys as chains', () => {
      expect(buildApi().isSupportedChain('constructor')).toBe(false);
    });
  });

  describe('getWalletApprovals', () => {
    it('should request the first page with the API key, page size and timeout', async () => {
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const page = walletApprovalsPageBuilder().build();
      mockDataSource.get.mockResolvedValue(rawify(page));

      const actual = await buildApi({ apiKey }).getWalletApprovals({
        chainId,
        safeAddress,
        cursor: null,
        timeoutMilliseconds,
      });

      expect(actual).toBe(page);
      expect(mockDataSource.get).toHaveBeenCalledWith({
        cacheDir: CacheRouter.getTokenApprovalsCacheDir({
          chainId,
          safeAddress,
          pageSize,
          cursor: null,
        }),
        url: `${baseUri}/wallets/${safeAddress}/approvals`,
        notFoundExpireTimeSeconds,
        expireTimeSeconds,
        networkRequest: {
          headers: { 'X-API-Key': apiKey },
          params: { chain: chainName, limit: pageSize },
          timeout: timeoutMilliseconds,
        },
      });
    });

    it('should pass the cursor of a later page', async () => {
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const cursor = faker.string.alphanumeric({ length: 40 });
      mockDataSource.get.mockResolvedValue(
        rawify(walletApprovalsPageBuilder().build()),
      );

      await buildApi({ apiKey }).getWalletApprovals({
        chainId,
        safeAddress,
        cursor,
        timeoutMilliseconds,
      });

      expect(mockDataSource.get).toHaveBeenCalledWith(
        expect.objectContaining({
          cacheDir: CacheRouter.getTokenApprovalsCacheDir({
            chainId,
            safeAddress,
            pageSize,
            cursor,
          }),
          networkRequest: expect.objectContaining({
            params: { chain: chainName, limit: pageSize, cursor },
          }),
        }),
      );
    });

    it('should send no API key header when none is configured', async () => {
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      mockDataSource.get.mockResolvedValue(
        rawify(walletApprovalsPageBuilder().build()),
      );

      await buildApi().getWalletApprovals({
        chainId,
        safeAddress,
        cursor: null,
        timeoutMilliseconds,
      });

      expect(mockDataSource.get).toHaveBeenCalledWith(
        expect.objectContaining({
          networkRequest: expect.objectContaining({ headers: {} }),
        }),
      );
    });

    it('should reject an unsupported chain without calling Moralis', async () => {
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const otherChainId = faker.string.numeric({ length: 6 });

      await expect(
        buildApi({ apiKey }).getWalletApprovals({
          chainId: otherChainId,
          safeAddress,
          cursor: null,
          timeoutMilliseconds,
        }),
      ).rejects.toThrow(
        new DataSourceError(
          `Token approvals are not supported on chain ${otherChainId}`,
          400,
        ),
      );
      expect(mockDataSource.get).not.toHaveBeenCalled();
    });

    it('should report any upstream response failure as a 503', async () => {
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const status = faker.helpers.arrayElement([
        400, 401, 402, 404, 429, 500, 502,
      ]);
      mockDataSource.get.mockRejectedValue(
        new NetworkResponseError(
          new URL(`${baseUri}/wallets/${safeAddress}/approvals`),
          { status } as Response,
          { message: faker.lorem.sentence() },
        ),
      );

      await expect(
        buildApi({ apiKey }).getWalletApprovals({
          chainId,
          safeAddress,
          cursor: null,
          timeoutMilliseconds,
        }),
      ).rejects.toEqual(
        new DataSourceError(
          `Token approvals provider unavailable (status ${status})`,
          503,
        ),
      );
    });

    it('should report a failure without a response as a 503', async () => {
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      mockDataSource.get.mockRejectedValue(new Error(faker.lorem.sentence()));

      await expect(
        buildApi({ apiKey }).getWalletApprovals({
          chainId,
          safeAddress,
          cursor: null,
          timeoutMilliseconds,
        }),
      ).rejects.toEqual(
        new DataSourceError(
          'Token approvals provider unavailable (no response)',
          503,
        ),
      );
    });
  });

  describe('getWalletApprovals with an empty body', () => {
    it('should report a body cut off by the timeout as a 503 and drop it from the cache', async () => {
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      mockDataSource.get.mockResolvedValue(rawify(null));

      await expect(
        buildApi({ apiKey }).getWalletApprovals({
          chainId,
          safeAddress,
          cursor: null,
          timeoutMilliseconds,
        }),
      ).rejects.toEqual(
        new DataSourceError(
          'Token approvals provider unavailable (empty response)',
          503,
        ),
      );
      expect(mockCacheService.deleteByKey).toHaveBeenCalledWith(
        CacheRouter.getTokenApprovalsCacheKey({ chainId, safeAddress }),
      );
    });
  });

  describe('clearWalletApprovals', () => {
    it('should delete every cached page of the Safe', async () => {
      const safeAddress = getAddress(faker.finance.ethereumAddress());

      await buildApi().clearWalletApprovals({ chainId, safeAddress });

      expect(mockCacheService.deleteByKey).toHaveBeenCalledWith(
        CacheRouter.getTokenApprovalsCacheKey({ chainId, safeAddress }),
      );
    });
  });
});
