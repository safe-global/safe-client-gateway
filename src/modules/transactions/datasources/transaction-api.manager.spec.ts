// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { MockedObject } from 'vitest';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import type { CacheFirstDataSource } from '#/datasources/cache/cache.first.data.source';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import type { IConfigApi } from '#/domain/interfaces/config-api.interface';
import type { ILoggingService } from '#/logging/logging.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { TransactionApiManager } from '#/modules/transactions/datasources/transaction-api.manager';
import { rawify } from '#/validation/entities/raw.entity';

const configurationService = {
  getOrThrow: vi.fn(),
} as MockedObject<IConfigurationService>;

const configurationServiceMock = vi.mocked(configurationService);

const configApi = {
  getChain: vi.fn(),
} as MockedObject<IConfigApi>;

const configApiMock = vi.mocked(configApi);

const dataSource = {
  get: vi.fn(),
} as MockedObject<CacheFirstDataSource>;

const dataSourceMock = vi.mocked(dataSource);

const cacheService = {} as MockedObject<ICacheService>;

const httpErrorFactory = {} as MockedObject<HttpErrorFactory>;

const networkService = {} as MockedObject<INetworkService>;

const mockLoggingService = {
  debug: vi.fn(),
} as MockedObject<ILoggingService>;

describe('Transaction API Manager Tests', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  const txServiceUrl = faker.internet.url({ appendSlash: false });
  const vpcTxServiceUrl = faker.internet.url({ appendSlash: false });

  /**
   * In the following tests, getBackbone is used to check the parameters to
   * which {@link CacheFirstDataSource} was called with.
   */
  it.each([
    [true, vpcTxServiceUrl],
    [false, txServiceUrl],
  ])('vpcUrl is %s', async (useVpcUrl, expectedUrl) => {
    const chain = chainBuilder()
      .with('transactionService', txServiceUrl)
      .with('vpcTransactionService', vpcTxServiceUrl)
      .build();
    const expirationTimeInSeconds = faker.number.int();
    const indexingExpirationTimeInSeconds = faker.number.int();
    const notFoundExpireTimeSeconds = faker.number.int();
    const ownersTtlSeconds = faker.number.int();
    const ownerTimeout = faker.number.int();
    configurationServiceMock.getOrThrow.mockImplementation((key) => {
      if (key === 'safeTransaction.useVpcUrl') {
        return useVpcUrl;
      }
      if (key === 'expirationTimeInSeconds.default') {
        return expirationTimeInSeconds;
      }
      if (key === 'expirationTimeInSeconds.indexing') {
        return indexingExpirationTimeInSeconds;
      }
      if (key === 'expirationTimeInSeconds.notFound.default') {
        return notFoundExpireTimeSeconds;
      }
      if (key === 'expirationTimeInSeconds.notFound.token') {
        return notFoundExpireTimeSeconds;
      }
      if (key === 'expirationTimeInSeconds.notFound.safe') {
        return notFoundExpireTimeSeconds;
      }
      if (key === 'owners.ownersTtlSeconds') {
        return ownersTtlSeconds;
      }
      if (key === 'httpClient.ownersTimeout') {
        return ownerTimeout;
      }
      // TODO: Remove after Vault decoding has been released
      if (key === 'application.isProduction') {
        return true;
      }

      throw new Error(`Unexpected key: ${key}`);
    });
    configApiMock.getChain.mockResolvedValue(rawify(chain));
    const target = new TransactionApiManager(
      configurationServiceMock,
      configApiMock,
      dataSourceMock,
      cacheService,
      httpErrorFactory,
      networkService,
      mockLoggingService,
    );

    const transactionApi = await target.getApi(chain.chainId);
    await transactionApi.getBackbone();

    expect(dataSourceMock.get).toHaveBeenCalledWith({
      cacheDir: expect.anything(),
      url: `${expectedUrl}/api/v1/about/`,
      notFoundExpireTimeSeconds: notFoundExpireTimeSeconds,
      expireTimeSeconds: expirationTimeInSeconds,
    });
  });
});
