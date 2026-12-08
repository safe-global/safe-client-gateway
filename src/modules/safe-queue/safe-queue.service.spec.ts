// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { type Address, getAddress, type Hex } from 'viem';
import type { MockedObject } from 'vitest';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import type { CacheFirstDataSource } from '#/datasources/cache/cache.first.data.source';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import { CircuitBreakerKeys } from '#/datasources/circuit-breaker/circuit-breaker.keys';
import { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { SAFE_QUEUE_SERVICE_MAX_LIMIT } from '#/domain/common/constants';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { delegateBuilder } from '#/modules/delegate/domain/entities/__tests__/delegate.builder';
import { messageBuilder } from '#/modules/messages/domain/entities/__tests__/message.builder';
import { safeQueueMultisigTransactionBuilder } from '#/modules/safe-queue/entities/__tests__/queue-multisig-transaction.builder';
import { SafeQueueService } from '#/modules/safe-queue/safe-queue.service';
import { declaredAttributionBuilder } from '#/modules/transactions/domain/entities/__tests__/declared-attribution.builder';
import {
  nestedTransactionDtoBuilder,
  proposeTransactionDtoBuilder,
} from '#/modules/transactions/routes/entities/__tests__/propose-transaction.dto.builder';
import { rawify } from '#/validation/entities/raw.entity';

const dataSource = {
  get: vi.fn(),
} as MockedObject<CacheFirstDataSource>;
const mockDataSource = vi.mocked(dataSource);

const cacheService = {
  deleteByKey: vi.fn(),
} as unknown as MockedObject<ICacheService>;
const mockCacheService = vi.mocked(cacheService);

const configurationService = {
  getOrThrow: vi.fn(),
} as MockedObject<IConfigurationService>;
const mockConfigurationService = vi.mocked(configurationService);

const networkService = vi.mocked({
  get: vi.fn(),
  post: vi.fn(),
  delete: vi.fn(),
} as MockedObject<INetworkService>);

const loggingService = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as MockedObject<ILoggingService>;
const mockLoggingService = vi.mocked(loggingService);

describe('SafeQueueService', () => {
  const chainId = faker.string.numeric();
  const baseUri = faker.internet.url({ appendSlash: false });
  const safeAddress = getAddress(faker.finance.ethereumAddress());
  const safeTxHash = faker.string.hexadecimal({ length: 64 });
  const messageHash = faker.string.hexadecimal({ length: 64 });
  const defaultExpirationTimeInSeconds = faker.number.int({ min: 1 });
  const notFoundExpirationTimeInSeconds = faker.number.int({ min: 1 });
  let service: SafeQueueService;

  beforeEach(() => {
    vi.resetAllMocks();
    mockConfigurationService.getOrThrow.mockImplementation((key) => {
      if (key === 'safeQueueService.baseUri') {
        return baseUri;
      }
      if (key === 'expirationTimeInSeconds.default') {
        return defaultExpirationTimeInSeconds;
      }
      if (key === 'expirationTimeInSeconds.notFound.default') {
        return notFoundExpirationTimeInSeconds;
      }
      throw new Error(`Unexpected key: ${key}`);
    });

    service = new SafeQueueService(
      mockConfigurationService,
      networkService,
      mockCacheService,
      mockDataSource,
      new HttpErrorFactory(),
      mockLoggingService,
    );
  });

  describe('getMultisigTransaction', () => {
    it('Should read the safe_queue_multisig_transaction cache key, not the tx-service multisig_transaction key', async () => {
      const tx = safeQueueMultisigTransactionBuilder()
        .with('safeTxHash', safeTxHash as Hex)
        .build();
      mockDataSource.get.mockResolvedValueOnce(rawify(tx));

      await service.getMultisigTransaction({ chainId, safeTxHash });

      expect(mockDataSource.get).toHaveBeenCalledTimes(1);
      const cacheDir = (
        mockDataSource.get.mock.calls[0][0] as { cacheDir: CacheDir }
      ).cacheDir;
      expect(cacheDir.key).toBe(
        `${chainId}_safe_queue_multisig_transaction_${safeTxHash}`,
      );
      expect(cacheDir.key).not.toBe(
        `${chainId}_multisig_transaction_${safeTxHash}`,
      );
    });
  });

  describe('getTransactionQueue', () => {
    it('Should read the safe_queue_multisig_transactions cache key, not the tx-service multisig_transactions key', async () => {
      mockDataSource.get.mockResolvedValueOnce(rawify({ results: [] }));

      await service.getTransactionQueue({ chainId, safeAddress });

      expect(mockDataSource.get).toHaveBeenCalledTimes(1);
      const cacheDir = (
        mockDataSource.get.mock.calls[0][0] as { cacheDir: CacheDir }
      ).cacheDir;
      expect(cacheDir.key).toBe(
        `${chainId}_safe_queue_multisig_transactions_${safeAddress}`,
      );
      expect(cacheDir.key).not.toBe(
        `${chainId}_multisig_transactions_${safeAddress}`,
      );
    });

    it('caches an omitted nonceOrder under the same field as an explicit "asc"', async () => {
      mockDataSource.get.mockResolvedValue(rawify({ results: [] }));

      await service.getTransactionQueue({ chainId, safeAddress });
      await service.getTransactionQueue({
        chainId,
        safeAddress,
        nonceOrder: 'asc',
      });

      const [omittedDir, explicitDir] = mockDataSource.get.mock.calls.map(
        (call) => (call[0] as { cacheDir: CacheDir }).cacheDir,
      );
      expect(omittedDir.field).toBe(explicitDir.field);
    });
  });

  describe('getMessageByHash', () => {
    it('Should read the safe_queue_message cache key, not the tx-service message key', async () => {
      mockDataSource.get.mockResolvedValueOnce(
        rawify(messageBuilder().build()),
      );

      await service.getMessageByHash({ chainId, messageHash });

      expect(mockDataSource.get).toHaveBeenCalledTimes(1);
      const cacheDir = (
        mockDataSource.get.mock.calls[0][0] as { cacheDir: CacheDir }
      ).cacheDir;
      expect(cacheDir.key).toBe(`${chainId}_safe_queue_message_${messageHash}`);
      expect(cacheDir.key).not.toBe(`${chainId}_message_${messageHash}`);
    });
  });

  describe('getMessagesBySafe', () => {
    it('Should read the safe_queue_messages cache key, not the tx-service messages key', async () => {
      mockDataSource.get.mockResolvedValueOnce(rawify({ results: [] }));

      await service.getMessagesBySafe({ chainId, safeAddress });

      expect(mockDataSource.get).toHaveBeenCalledTimes(1);
      const cacheDir = (
        mockDataSource.get.mock.calls[0][0] as { cacheDir: CacheDir }
      ).cacheDir;
      expect(cacheDir.key).toBe(
        `${chainId}_safe_queue_messages_${safeAddress}`,
      );
      expect(cacheDir.key).not.toBe(`${chainId}_messages_${safeAddress}`);
    });
  });

  describe('getDelegates', () => {
    it('Should read the safe_queue_delegates cache key, not the tx-service delegates key', async () => {
      mockDataSource.get.mockResolvedValueOnce(
        rawify({ results: [delegateBuilder().build()] }),
      );

      await service.getDelegates({ chainId, safeAddress });

      expect(mockDataSource.get).toHaveBeenCalledTimes(1);
      const cacheDir = (
        mockDataSource.get.mock.calls[0][0] as { cacheDir: CacheDir }
      ).cacheDir;
      expect(cacheDir.key).toBe(
        `${chainId}_safe_queue_delegates_${safeAddress}`,
      );
      expect(cacheDir.key).not.toBe(`${chainId}_delegates_${safeAddress}`);
    });

    it('Should forward the label filter to the queue service', async () => {
      const delegator = getAddress(faker.finance.ethereumAddress());
      const label = faker.word.words();
      mockDataSource.get.mockResolvedValueOnce(rawify({ results: [] }));

      await service.getDelegates({ chainId, delegator, label });

      expect(mockDataSource.get).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${baseUri}/api/v1/delegates`,
          networkRequest: expect.objectContaining({
            params: expect.objectContaining({
              chainId: Number(chainId),
              delegator,
              label,
            }),
          }),
        }),
      );
    });
  });

  describe('getMultisigTransactionWithNoCache', () => {
    it('Should fetch the transaction from the network without the cache', async () => {
      const tx = safeQueueMultisigTransactionBuilder()
        .with('safeTxHash', safeTxHash as Hex)
        .build();
      networkService.get.mockResolvedValueOnce({
        status: 200,
        data: rawify(tx),
      });

      const actual = await service.getMultisigTransactionWithNoCache({
        safeTxHash,
      });

      expect(actual).toBe(tx);
      expect(networkService.get).toHaveBeenCalledWith({
        url: `${baseUri}/api/v1/multisig-transactions/${safeTxHash}`,
        networkRequest: {
          circuitBreaker: {
            key: CircuitBreakerKeys.getSafeQueueServiceKey(),
          },
        },
      });
      expect(mockDataSource.get).not.toHaveBeenCalled();
    });
  });

  describe('getTransactionQueueForSafes', () => {
    const spaceId = faker.number.int({ min: 1 });
    const limit = faker.number.int({
      min: 1,
      max: SAFE_QUEUE_SERVICE_MAX_LIMIT,
    });
    const offset = faker.number.int({ min: 0, max: 100 });

    it('Should request every Safe once, with its chains, through the cache of the Space', async () => {
      const otherChainId = faker.string.numeric({ length: 6 });
      const otherSafeAddress = getAddress(faker.finance.ethereumAddress());
      const page = rawify({
        count: 1,
        next: null,
        previous: null,
        results: [safeQueueMultisigTransactionBuilder().build()],
      });
      mockDataSource.get.mockResolvedValueOnce(page);

      const actual = await service.getTransactionQueueForSafes({
        spaceId,
        safes: [
          { chainId, safeAddress },
          { chainId: otherChainId, safeAddress },
          { chainId, safeAddress },
          { chainId, safeAddress: otherSafeAddress },
        ],
        limit,
        offset,
      });

      expect(actual).toBe(page);
      const safes = [
        [safeAddress, ...[chainId, otherChainId].toSorted()].join(':'),
        `${otherSafeAddress}:${chainId}`,
      ];
      expect(mockDataSource.get).toHaveBeenCalledExactlyOnceWith({
        cacheDir: CacheRouter.getSpaceTransactionQueueCacheDir({
          spaceId,
          safes,
          limit,
          offset,
        }),
        url: `${baseUri}/api/v1/multisig-transactions/queue`,
        expireTimeSeconds: defaultExpirationTimeInSeconds,
        notFoundExpireTimeSeconds: notFoundExpirationTimeInSeconds,
        networkRequest: {
          params: {
            safes,
            nonceOrder: 'asc',
            limit,
            offset,
          },
          circuitBreaker: {
            key: CircuitBreakerKeys.getSafeQueueServiceKey(),
          },
        },
      });
      expect(networkService.get).not.toHaveBeenCalled();
    });

    it('Should request the chains of a Safe in the same order whatever order they come in', async () => {
      const otherChainId = faker.string.numeric({ length: 6 });
      const safes = [
        { chainId, safeAddress },
        { chainId: otherChainId, safeAddress },
      ];
      mockDataSource.get.mockResolvedValue(rawify({ results: [] }));

      await service.getTransactionQueueForSafes({
        spaceId,
        safes,
        limit,
        offset,
      });
      await service.getTransactionQueueForSafes({
        spaceId,
        safes: safes.toReversed(),
        limit,
        offset,
      });

      const expectedSafes = [
        [safeAddress, ...[chainId, otherChainId].toSorted()].join(':'),
      ];
      const expected = expect.objectContaining({
        cacheDir: CacheRouter.getSpaceTransactionQueueCacheDir({
          spaceId,
          safes: expectedSafes,
          limit,
          offset,
        }),
        networkRequest: expect.objectContaining({
          params: expect.objectContaining({ safes: expectedSafes }),
        }),
      });
      expect(mockDataSource.get).toHaveBeenCalledTimes(2);
      expect(mockDataSource.get).toHaveBeenNthCalledWith(1, expected);
      expect(mockDataSource.get).toHaveBeenNthCalledWith(2, expected);
    });

    it('Should key the cache by Space id', async () => {
      mockDataSource.get.mockResolvedValueOnce(rawify({ results: [] }));

      await service.getTransactionQueueForSafes({
        spaceId,
        safes: [{ chainId, safeAddress }],
        limit,
        offset,
      });

      expect(mockDataSource.get).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          cacheDir: expect.objectContaining({
            key: CacheRouter.getSpaceTransactionQueueCacheKey(spaceId),
          }),
        }),
      );
    });

    it('Should cache the same page for another set of Safes under another field', async () => {
      mockDataSource.get.mockResolvedValue(rawify({ results: [] }));
      const otherSafeAddress = getAddress(faker.finance.ethereumAddress());

      await service.getTransactionQueueForSafes({
        spaceId,
        safes: [{ chainId, safeAddress }],
        limit,
        offset,
      });
      await service.getTransactionQueueForSafes({
        spaceId,
        safes: [
          { chainId, safeAddress },
          { chainId, safeAddress: otherSafeAddress },
        ],
        limit,
        offset,
      });

      expect(mockDataSource.get).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          cacheDir: CacheRouter.getSpaceTransactionQueueCacheDir({
            spaceId,
            safes: [`${safeAddress}:${chainId}`],
            limit,
            offset,
          }),
        }),
      );
      expect(mockDataSource.get).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          cacheDir: CacheRouter.getSpaceTransactionQueueCacheDir({
            spaceId,
            safes: [
              `${safeAddress}:${chainId}`,
              `${otherSafeAddress}:${chainId}`,
            ],
            limit,
            offset,
          }),
        }),
      );
    });

    it('Should cap the limit at the queue service maximum', async () => {
      mockDataSource.get.mockResolvedValueOnce(rawify({ results: [] }));

      await service.getTransactionQueueForSafes({
        spaceId,
        safes: [{ chainId, safeAddress }],
        limit: faker.number.int({
          min: SAFE_QUEUE_SERVICE_MAX_LIMIT + 1,
          max: SAFE_QUEUE_SERVICE_MAX_LIMIT * 3,
        }),
        offset,
      });

      expect(mockDataSource.get).toHaveBeenCalledWith(
        expect.objectContaining({
          networkRequest: expect.objectContaining({
            params: expect.objectContaining({
              limit: SAFE_QUEUE_SERVICE_MAX_LIMIT,
            }),
          }),
        }),
      );
    });

    it('Should map a network failure through the HTTP error factory', async () => {
      const status = faker.internet.httpStatusCode({ types: ['serverError'] });
      const message = faker.lorem.sentence();
      mockDataSource.get.mockRejectedValueOnce(
        new NetworkResponseError(
          new URL(`${baseUri}/api/v1/multisig-transactions/queue`),
          { status } as Response,
          { message },
        ),
      );

      await expect(
        service.getTransactionQueueForSafes({
          spaceId,
          safes: [{ chainId, safeAddress }],
          limit,
          offset,
        }),
      ).rejects.toThrow(new DataSourceError(message, status));
    });
  });

  describe('limit capping', () => {
    const listCalls = [
      [
        'getTransactionQueue',
        (limit: number): Promise<unknown> =>
          service.getTransactionQueue({ chainId, safeAddress, limit }),
      ],
      [
        'getDelegates',
        (limit: number): Promise<unknown> =>
          service.getDelegates({ chainId, safeAddress, limit }),
      ],
      [
        'getMessagesBySafe',
        (limit: number): Promise<unknown> =>
          service.getMessagesBySafe({ chainId, safeAddress, limit }),
      ],
    ] as const;

    it.each(listCalls)(
      '%s caps the limit at the queue service maximum',
      async (_name, call) => {
        mockDataSource.get.mockResolvedValueOnce(rawify({ results: [] }));

        await call(
          faker.number.int({
            min: SAFE_QUEUE_SERVICE_MAX_LIMIT + 1,
            max: SAFE_QUEUE_SERVICE_MAX_LIMIT * 3,
          }),
        );

        expect(mockDataSource.get).toHaveBeenCalledWith(
          expect.objectContaining({
            networkRequest: expect.objectContaining({
              params: expect.objectContaining({
                limit: SAFE_QUEUE_SERVICE_MAX_LIMIT,
              }),
            }),
          }),
        );
      },
    );

    it.each(listCalls)(
      '%s forwards a limit within the queue service maximum',
      async (_name, call) => {
        const limit = faker.number.int({
          min: 1,
          max: SAFE_QUEUE_SERVICE_MAX_LIMIT,
        });
        mockDataSource.get.mockResolvedValueOnce(rawify({ results: [] }));

        await call(limit);

        expect(mockDataSource.get).toHaveBeenCalledWith(
          expect.objectContaining({
            networkRequest: expect.objectContaining({
              params: expect.objectContaining({ limit }),
            }),
          }),
        );
      },
    );
  });

  describe('postConfirmation', () => {
    const signature = faker.string.hexadecimal({ length: 130 });

    it('Should post the signature without reading the transaction back', async () => {
      networkService.post.mockResolvedValueOnce({
        data: rawify([]),
        status: 201,
      });

      await expect(
        service.postConfirmation({ chainId, safeTxHash, signature }),
      ).resolves.toBeUndefined();

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${baseUri}/api/v1/multisig-transactions/${safeTxHash}/signatures`,
          data: { signatures: [signature] },
        }),
      );
      expect(mockCacheService.deleteByKey).not.toHaveBeenCalled();
      expect(mockDataSource.get).not.toHaveBeenCalled();
    });

    it('Should throw when posting the signature fails', async () => {
      networkService.post.mockRejectedValueOnce(new Error('upstream failure'));

      await expect(
        service.postConfirmation({ chainId, safeTxHash, signature }),
      ).rejects.toThrow();
    });
  });

  describe('clearMultisigTransaction', () => {
    it('Should delete the safe_queue_multisig_transaction cache key', async () => {
      await service.clearMultisigTransaction({ chainId, safeTxHash });

      expect(mockCacheService.deleteByKey).toHaveBeenCalledTimes(1);
      expect(mockCacheService.deleteByKey).toHaveBeenCalledWith(
        `${chainId}_safe_queue_multisig_transaction_${safeTxHash}`,
      );
    });
  });

  describe('clearAllTransactions', () => {
    it('Should delete the safe_queue_multisig_transactions cache key (regression: previously deleted unrelated all_transactions key)', async () => {
      await service.clearAllTransactions({ chainId, safeAddress });

      expect(mockCacheService.deleteByKey).toHaveBeenCalledTimes(1);
      expect(mockCacheService.deleteByKey).toHaveBeenCalledWith(
        `${chainId}_safe_queue_multisig_transactions_${safeAddress}`,
      );
      expect(mockCacheService.deleteByKey).not.toHaveBeenCalledWith(
        `${chainId}_all_transactions_${safeAddress}`,
      );
    });
  });

  describe('clearSpaceTransactionQueue', () => {
    it('Should delete the cache key of the Space queue', async () => {
      const spaceId = faker.number.int({ min: 1 });

      await service.clearSpaceTransactionQueue({ spaceId });

      expect(mockCacheService.deleteByKey).toHaveBeenCalledExactlyOnceWith(
        `${spaceId}_space_transaction_queue`,
      );
    });
  });

  describe('clearMessagesBySafe', () => {
    it('Should delete the safe_queue_messages cache key', async () => {
      await service.clearMessagesBySafe({ chainId, safeAddress });

      expect(mockCacheService.deleteByKey).toHaveBeenCalledTimes(1);
      expect(mockCacheService.deleteByKey).toHaveBeenCalledWith(
        `${chainId}_safe_queue_messages_${safeAddress}`,
      );
    });
  });

  describe('clearMessagesByHash', () => {
    it('Should delete the safe_queue_message cache key', async () => {
      await service.clearMessagesByHash({ chainId, messageHash });

      expect(mockCacheService.deleteByKey).toHaveBeenCalledTimes(1);
      expect(mockCacheService.deleteByKey).toHaveBeenCalledWith(
        `${chainId}_safe_queue_message_${messageHash}`,
      );
    });
  });

  describe('clearDelegates', () => {
    it('Should delete the safe_queue_delegates cache key', async () => {
      await service.clearDelegates({
        chainId,
        safeAddress: safeAddress as Address,
      });

      expect(mockCacheService.deleteByKey).toHaveBeenCalledTimes(1);
      expect(mockCacheService.deleteByKey).toHaveBeenCalledWith(
        `${chainId}_safe_queue_delegates_${safeAddress}`,
      );
    });
  });

  describe('getMultisigTransactionsBatch chunking', () => {
    // Each `safeTxHash=0x<64 hex>&` query pair is ~79 bytes. nginx's default
    // `large_client_header_buffers 4 8k` rejects request lines over ~8KB, AWS
    // ALB caps at 16KB, and many WAFs cap at 8KB. With 200 hashes the URL grows
    // past 16KB. Chunking at 50 keeps each request under ~4KB.
    it('chunks a 200-hash batch across multiple parallel calls under the URL safety threshold', async () => {
      const hashes = Array.from({ length: 200 }, () =>
        faker.string.hexadecimal({ length: 64 }),
      );
      mockDataSource.get.mockResolvedValue(rawify([]));

      await service.getMultisigTransactionsBatch({
        chainId,
        safeTxHashes: hashes,
      });

      expect(mockDataSource.get).toHaveBeenCalledTimes(4);
    });

    it('issues a single call when input fits within one chunk', async () => {
      const hashes = Array.from({ length: 30 }, () =>
        faker.string.hexadecimal({ length: 64 }),
      );
      mockDataSource.get.mockResolvedValueOnce(rawify([]));

      await service.getMultisigTransactionsBatch({
        chainId,
        safeTxHashes: hashes,
      });

      expect(mockDataSource.get).toHaveBeenCalledTimes(1);
    });

    it('sends one repeated safeTxHash query param per hash', async () => {
      const hashes = Array.from(
        { length: faker.number.int({ min: 2, max: 50 }) },
        () => faker.string.hexadecimal({ length: 64 }),
      );
      mockDataSource.get.mockResolvedValueOnce(rawify([]));

      await service.getMultisigTransactionsBatch({
        chainId,
        safeTxHashes: hashes,
      });

      expect(mockDataSource.get).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${baseUri}/api/v1/multisig-transactions/batch?${hashes
            .map((hash) => `safeTxHash=${hash}`)
            .join('&')}`,
        }),
      );
    });

    it('returns empty without hitting the network when input is empty', async () => {
      const result = await service.getMultisigTransactionsBatch({
        chainId,
        safeTxHashes: [],
      });

      expect(mockDataSource.get).not.toHaveBeenCalled();
      expect(result).toEqual([]);
    });

    it('caches each chunk under a hash of its safeTxHashes, distinct per chunk', async () => {
      const hashes = Array.from({ length: 60 }, () =>
        faker.string.hexadecimal({ length: 64 }),
      );
      mockDataSource.get.mockResolvedValue(rawify([]));

      await service.getMultisigTransactionsBatch({
        chainId,
        safeTxHashes: hashes,
      });

      const cacheDirs = mockDataSource.get.mock.calls.map(
        (call) => (call[0] as { cacheDir: CacheDir }).cacheDir,
      );
      expect(cacheDirs[0].field).not.toBe(cacheDirs[1].field);
      expect(cacheDirs[0].key).toBe(cacheDirs[1].key);
    });

    it('logs and omits a chunk that fails, while still returning the other chunks', async () => {
      const hashes = Array.from({ length: 60 }, () =>
        faker.string.hexadecimal({ length: 64 }),
      );
      const fulfilledTx = safeQueueMultisigTransactionBuilder().build();
      const error = new Error('chunk failed');
      mockDataSource.get
        .mockResolvedValueOnce(rawify([fulfilledTx]))
        .mockRejectedValueOnce(error);

      const result = await service.getMultisigTransactionsBatch({
        chainId,
        safeTxHashes: hashes,
      });

      expect(result).toEqual([fulfilledTx]);
      expect(mockLoggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          chainId,
          safeTxHashes: hashes.slice(50),
          error,
        }),
      );
    });

    it('sanitizes a malicious originUrl protocol to null without dropping the row', async () => {
      const tx = safeQueueMultisigTransactionBuilder()
        .with('originName', 'Evil')
        .with('originUrl', 'javascript:alert(1)' as unknown as string)
        .build();
      mockDataSource.get.mockResolvedValueOnce(rawify([tx]));

      const result = await service.getMultisigTransactionsBatch({
        chainId,
        safeTxHashes: [tx.safeTxHash],
      });

      expect(result).toHaveLength(1);
      expect(result[0].originUrl).toBeNull();
      expect(result[0].originName).toBe('Evil');
    });
  });

  describe('proposeTransaction note handling', () => {
    it('sends the note the origin carries', async () => {
      const note = faker.lorem.sentence();
      const dto = proposeTransactionDtoBuilder()
        .with(
          'origin',
          JSON.stringify({
            name: faker.company.name(),
            url: faker.internet.url({ appendSlash: false }),
            note,
          }),
        )
        .build();
      networkService.post.mockResolvedValueOnce({
        data: rawify(safeQueueMultisigTransactionBuilder().build()),
        status: 201,
      });

      await service.proposeTransaction({
        chainId,
        safeAddress,
        proposeTransactionDto: dto,
      });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ notes: note }),
        }),
      );
    });

    it.each([
      ['no note', {}],
      ['an empty note', { note: '' }],
      ['a whitespace-only note', { note: ' \n\t ' }],
    ])('sends a null note when the origin has %s', async (_, fields) => {
      const dto = proposeTransactionDtoBuilder()
        .with(
          'origin',
          JSON.stringify({
            name: faker.company.name(),
            url: faker.internet.url({ appendSlash: false }),
            ...fields,
          }),
        )
        .build();
      networkService.post.mockResolvedValueOnce({
        data: rawify(safeQueueMultisigTransactionBuilder().build()),
        status: 201,
      });

      await service.proposeTransaction({
        chainId,
        safeAddress,
        proposeTransactionDto: dto,
      });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ notes: null }),
        }),
      );
    });
  });

  describe('proposeTransaction nestedTransaction handling', () => {
    it.each([
      ['an empty', ''],
      ['a whitespace-only', ' \n\t '],
    ])('sends a null nested note for %s note', async (_, notes) => {
      const dto = proposeTransactionDtoBuilder()
        .with(
          'nestedTransaction',
          nestedTransactionDtoBuilder().with('notes', notes).build(),
        )
        .build();
      networkService.post.mockResolvedValueOnce({
        data: rawify(safeQueueMultisigTransactionBuilder().build()),
        status: 201,
      });

      await service.proposeTransaction({
        chainId,
        safeAddress,
        proposeTransactionDto: dto,
      });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            nestedTransaction: expect.objectContaining({ notes: null }),
          }),
        }),
      );
    });

    it('sends the nested transaction field-by-field with a numeric nonce and its note', async () => {
      const nested = nestedTransactionDtoBuilder()
        .with('notes', faker.lorem.words(3))
        .build();
      const dto = proposeTransactionDtoBuilder()
        .with('nestedTransaction', nested)
        .build();
      networkService.post.mockResolvedValueOnce({
        data: rawify(safeQueueMultisigTransactionBuilder().build()),
        status: 201,
      });

      await service.proposeTransaction({
        chainId,
        safeAddress,
        proposeTransactionDto: dto,
      });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            nestedTransaction: {
              to: nested.to,
              value: nested.value,
              data: nested.data,
              operation: nested.operation,
              safeTxGas: nested.safeTxGas,
              baseGas: nested.baseGas,
              gasPrice: nested.gasPrice,
              gasToken: nested.gasToken,
              refundReceiver: nested.refundReceiver,
              nonce: Number(nested.nonce),
              notes: nested.notes,
            },
          }),
        }),
      );
    });

    it('sends a null nestedTransaction when the proposal has no child', async () => {
      const dto = proposeTransactionDtoBuilder()
        .with('nestedTransaction', null)
        .build();
      networkService.post.mockResolvedValueOnce({
        data: rawify(safeQueueMultisigTransactionBuilder().build()),
        status: 201,
      });

      await service.proposeTransaction({
        chainId,
        safeAddress,
        proposeTransactionDto: dto,
      });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ nestedTransaction: null }),
        }),
      );
    });
  });

  describe('declared attribution', () => {
    it('sends the declared attribution of a proposal to the queue service', async () => {
      const declared = declaredAttributionBuilder().build();
      const origin = {
        name: faker.company.name(),
        url: faker.internet.url({ appendSlash: false }),
      };
      const dto = proposeTransactionDtoBuilder()
        .with('origin', JSON.stringify(origin))
        .with('declared', declared)
        .build();
      networkService.post.mockResolvedValueOnce({
        data: rawify(safeQueueMultisigTransactionBuilder().build()),
        status: 201,
      });

      await service.proposeTransaction({
        chainId,
        safeAddress,
        proposeTransactionDto: dto,
      });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            declared,
            originName: origin.name,
            originUrl: origin.url,
          }),
        }),
      );
    });

    it('sends null declared attribution when the proposal has none', async () => {
      const dto = proposeTransactionDtoBuilder().with('declared', null).build();
      networkService.post.mockResolvedValueOnce({
        data: rawify(safeQueueMultisigTransactionBuilder().build()),
        status: 201,
      });

      await service.proposeTransaction({
        chainId,
        safeAddress,
        proposeTransactionDto: dto,
      });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ declared: null }),
        }),
      );
    });

    it('sends the declared attribution only at the top level of a nested proposal', async () => {
      const nested = nestedTransactionDtoBuilder().build();
      const dto = proposeTransactionDtoBuilder()
        .with('nestedTransaction', nested)
        .build();
      networkService.post.mockResolvedValueOnce({
        data: rawify(safeQueueMultisigTransactionBuilder().build()),
        status: 201,
      });

      await service.proposeTransaction({
        chainId,
        safeAddress,
        proposeTransactionDto: dto,
      });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            declared: dto.declared,
            nestedTransaction: expect.not.objectContaining({
              declared: expect.anything(),
            }),
          }),
        }),
      );
    });

    it('sends the declared attribution of a message to the queue service', async () => {
      const declared = declaredAttributionBuilder().build();
      const origin = {
        name: faker.company.name(),
        url: faker.internet.url({ appendSlash: false }),
      };
      networkService.post.mockResolvedValueOnce({
        data: rawify({}),
        status: 201,
      });

      await service.postMessage({
        chainId,
        safeAddress,
        message: faker.lorem.sentence(),
        signature: faker.string.hexadecimal({ length: 130 }),
        origin: JSON.stringify(origin),
        declared,
      });

      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            declared,
            originName: origin.name,
            originUrl: origin.url,
          }),
        }),
      );
    });
  });

  describe('circuit breaker', () => {
    const withCircuitBreakerKey = expect.objectContaining({
      networkRequest: expect.objectContaining({
        circuitBreaker: {
          key: CircuitBreakerKeys.getSafeQueueServiceKey(),
        },
      }),
    });

    it('proposeTransaction includes the queue circuit breaker key', async () => {
      networkService.post.mockResolvedValueOnce({
        data: rawify(safeQueueMultisigTransactionBuilder().build()),
        status: 201,
      });

      await service.proposeTransaction({
        chainId,
        safeAddress,
        proposeTransactionDto: proposeTransactionDtoBuilder().build(),
      });

      expect(networkService.post).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('getMultisigTransaction includes the queue circuit breaker key', async () => {
      mockDataSource.get.mockResolvedValueOnce(
        rawify(safeQueueMultisigTransactionBuilder().build()),
      );

      await service.getMultisigTransaction({ chainId, safeTxHash });

      expect(mockDataSource.get).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('getMultisigTransactionsBatch includes the queue circuit breaker key', async () => {
      mockDataSource.get.mockResolvedValueOnce(rawify([]));

      await service.getMultisigTransactionsBatch({
        chainId,
        safeTxHashes: [safeTxHash],
      });

      expect(mockDataSource.get).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('getTransactionQueue includes the queue circuit breaker key', async () => {
      mockDataSource.get.mockResolvedValueOnce(rawify({ results: [] }));

      await service.getTransactionQueue({ chainId, safeAddress });

      expect(mockDataSource.get).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('postConfirmation includes the queue circuit breaker key', async () => {
      networkService.post.mockResolvedValueOnce({
        data: rawify([]),
        status: 200,
      });

      await service.postConfirmation({
        chainId,
        safeTxHash,
        signature: faker.string.hexadecimal({ length: 16 }),
      });

      expect(networkService.post).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('deleteTransaction includes the queue circuit breaker key', async () => {
      networkService.delete.mockResolvedValueOnce({
        data: rawify({}),
        status: 204,
      });

      await service.deleteTransaction({
        chainId,
        safeTxHash,
        signature: faker.string.hexadecimal({ length: 16 }),
      });

      expect(networkService.delete).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('getDelegates includes the queue circuit breaker key', async () => {
      mockDataSource.get.mockResolvedValueOnce(
        rawify({ results: [delegateBuilder().build()] }),
      );

      await service.getDelegates({ chainId, safeAddress });

      expect(mockDataSource.get).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('postDelegate includes the queue circuit breaker key', async () => {
      networkService.post.mockResolvedValueOnce({
        data: rawify({}),
        status: 201,
      });

      await service.postDelegate({
        chainId,
        safeAddress,
        delegate: getAddress(faker.finance.ethereumAddress()),
        delegator: getAddress(faker.finance.ethereumAddress()),
        signature: faker.string.hexadecimal({ length: 16 }),
        label: faker.lorem.word(),
      });

      expect(networkService.post).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('deleteDelegate includes the queue circuit breaker key', async () => {
      networkService.delete.mockResolvedValueOnce({
        data: rawify({}),
        status: 204,
      });

      await service.deleteDelegate({
        chainId,
        delegate: getAddress(faker.finance.ethereumAddress()),
        delegator: getAddress(faker.finance.ethereumAddress()),
        safeAddress,
        signature: faker.string.hexadecimal({ length: 16 }),
      });

      expect(networkService.delete).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('getMessageByHash includes the queue circuit breaker key', async () => {
      mockDataSource.get.mockResolvedValueOnce(
        rawify(messageBuilder().build()),
      );

      await service.getMessageByHash({ chainId, messageHash });

      expect(mockDataSource.get).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('getMessagesBySafe includes the queue circuit breaker key', async () => {
      mockDataSource.get.mockResolvedValueOnce(rawify({ results: [] }));

      await service.getMessagesBySafe({ chainId, safeAddress });

      expect(mockDataSource.get).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('postMessage includes the queue circuit breaker key', async () => {
      networkService.post.mockResolvedValueOnce({
        data: rawify({}),
        status: 201,
      });

      await service.postMessage({
        chainId,
        safeAddress,
        message: faker.lorem.sentence(),
        signature: faker.string.hexadecimal({ length: 16 }),
        origin: null,
        declared: declaredAttributionBuilder().build(),
      });

      expect(networkService.post).toHaveBeenCalledWith(withCircuitBreakerKey);
    });

    it('postMessageSignature includes the queue circuit breaker key', async () => {
      networkService.post.mockResolvedValueOnce({
        data: rawify({}),
        status: 200,
      });

      await service.postMessageSignature({
        chainId,
        messageHash,
        signature: faker.string.hexadecimal({ length: 16 }) as Hex,
      });

      expect(networkService.post).toHaveBeenCalledWith(withCircuitBreakerKey);
    });
  });
});
