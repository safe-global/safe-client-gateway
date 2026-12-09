// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  type Address,
  BaseError,
  ContractFunctionExecutionError,
  erc20Abi,
  getAddress,
  HttpRequestError,
  LimitExceededRpcError,
  multicall3Abi,
  type PublicClient,
  ResourceUnavailableRpcError,
  TimeoutError,
} from 'viem';
import type { MockedObject } from 'vitest';
import { ZodError } from 'zod';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { IBlockchainApiManager } from '#/domain/interfaces/blockchain-api.manager.interface';
import type { ILoggingService } from '#/logging/logging.interface';
import type { MoralisApi } from '#/modules/token-approvals/datasources/moralis-api.service';
import { walletApprovalsPageBuilder } from '#/modules/token-approvals/domain/entities/__tests__/wallet-approval.builder';
import type { WalletApprovalsPage } from '#/modules/token-approvals/domain/entities/wallet-approval.entity';
import { TokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository';
import { type Raw, rawify } from '#/validation/entities/raw.entity';

const mockMoralisApi = vi.mocked({
  isSupportedChain: vi.fn(),
  getWalletApprovals: vi.fn(),
  clearWalletApprovals: vi.fn(),
} as MockedObject<MoralisApi>);

const mockMulticall = vi.fn();

const mockBlockchainApiManager = vi.mocked({
  getUncachedApi: vi.fn(),
} as MockedObject<IBlockchainApiManager>);

const mockLoggingService = vi.mocked({
  warn: vi.fn(),
} as MockedObject<ILoggingService>);

function randomAddress(): Address {
  return getAddress(faker.finance.ethereumAddress());
}

function revertedCall(
  functionName: 'allowance' | 'decimals',
): ContractFunctionExecutionError {
  return new ContractFunctionExecutionError(new BaseError('reverted'), {
    abi: erc20Abi,
    functionName,
    args: [],
  });
}

function failedBatch(cause: BaseError): ContractFunctionExecutionError {
  return new ContractFunctionExecutionError(cause, {
    abi: multicall3Abi,
    functionName: 'aggregate3',
    args: [[]],
  });
}

const rpcFailures: Array<[string, () => BaseError]> = [
  [
    'a network failure',
    () => new HttpRequestError({ url: faker.internet.url(), status: 429 }),
  ],
  [
    'a timeout',
    () => new TimeoutError({ body: {}, url: faker.internet.url() }),
  ],
  [
    'a rate limit',
    () => new LimitExceededRpcError(new BaseError('limit exceeded')),
  ],
  [
    'an unavailable resource',
    () => new ResourceUnavailableRpcError(new BaseError('unavailable')),
  ],
];

describe('TokenApprovalsRepository', () => {
  const chainId = faker.string.numeric();
  const multicallAddress = randomAddress();
  let maxPages: number;
  let rpcTimeoutMilliseconds: number;
  let moralisTimeoutMilliseconds: number;
  let multicallBatchSize: number;
  let isolatedReadBatchSize: number;
  let target: TokenApprovalsRepository;

  beforeEach(() => {
    maxPages = faker.number.int({ min: 2, max: 5 });
    const fakeConfigurationService = new FakeConfigurationService();
    rpcTimeoutMilliseconds = faker.number.int({ min: 500, max: 2_000 });
    fakeConfigurationService.set('tokenApprovals.moralis.maxPages', maxPages);
    moralisTimeoutMilliseconds = faker.number.int({ min: 1_000, max: 5_000 });
    fakeConfigurationService.set(
      'tokenApprovals.moralis.timeoutMilliseconds',
      moralisTimeoutMilliseconds,
    );
    fakeConfigurationService.set(
      'tokenApprovals.rpcTimeoutMilliseconds',
      rpcTimeoutMilliseconds,
    );
    fakeConfigurationService.set(
      'tokenApprovals.multicallAddress',
      multicallAddress,
    );
    multicallBatchSize = faker.number.int({ min: 512, max: 4_096 });
    fakeConfigurationService.set(
      'tokenApprovals.multicallBatchSize',
      multicallBatchSize,
    );
    isolatedReadBatchSize = faker.number.int({ min: 1, max: 3 });
    fakeConfigurationService.set(
      'tokenApprovals.isolatedReadBatchSize',
      isolatedReadBatchSize,
    );
    mockBlockchainApiManager.getUncachedApi.mockResolvedValue({
      multicall: mockMulticall,
    } as unknown as PublicClient);
    target = new TokenApprovalsRepository(
      fakeConfigurationService,
      mockBlockchainApiManager,
      mockLoggingService,
      mockMoralisApi,
    );
  });

  describe('getApprovals', () => {
    it('should share one provider read between concurrent requests for the same Safe', async () => {
      const safeAddress = randomAddress();
      const page = walletApprovalsPageBuilder().with('cursor', null).build();
      mockMoralisApi.getWalletApprovals.mockResolvedValue(rawify(page));

      const [first, second] = await Promise.all([
        target.getApprovals({ chainId, safeAddress }),
        target.getApprovals({ chainId, safeAddress }),
      ]);

      expect(first).toEqual({ approvals: page.result, isComplete: true });
      expect(second).toBe(first);
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenCalledTimes(1);
    });

    it('should read again once the shared read has settled', async () => {
      const safeAddress = randomAddress();
      const page = walletApprovalsPageBuilder().with('cursor', null).build();
      mockMoralisApi.getWalletApprovals.mockResolvedValue(rawify(page));

      await target.getApprovals({ chainId, safeAddress });
      await target.getApprovals({ chainId, safeAddress });

      expect(mockMoralisApi.getWalletApprovals).toHaveBeenCalledTimes(2);
    });

    it('should not share a read between Safes on the same chain', async () => {
      const safeAddresses = [randomAddress(), randomAddress()];
      const pages = safeAddresses.map(() =>
        walletApprovalsPageBuilder().with('cursor', null).build(),
      );
      mockMoralisApi.getWalletApprovals.mockImplementation((args) =>
        Promise.resolve(rawify(pages[safeAddresses.indexOf(args.safeAddress)])),
      );

      const actual = await Promise.all(
        safeAddresses.map((safeAddress) =>
          target.getApprovals({ chainId, safeAddress }),
        ),
      );

      expect(actual).toEqual(
        pages.map((page) => ({ approvals: page.result, isComplete: true })),
      );
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenCalledTimes(2);
    });

    it('should not share a read between chains for the same Safe', async () => {
      const safeAddress = randomAddress();
      const chainIds = [chainId, `${chainId}${faker.string.numeric()}`];
      const pages = chainIds.map(() =>
        walletApprovalsPageBuilder().with('cursor', null).build(),
      );
      mockMoralisApi.getWalletApprovals.mockImplementation((args) =>
        Promise.resolve(rawify(pages[chainIds.indexOf(args.chainId)])),
      );

      const actual = await Promise.all(
        chainIds.map((id) => target.getApprovals({ chainId: id, safeAddress })),
      );

      expect(actual).toEqual(
        pages.map((page) => ({ approvals: page.result, isComplete: true })),
      );
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenCalledTimes(2);
    });

    it('should read again after the shared read failed', async () => {
      const safeAddress = randomAddress();
      const error = new DataSourceError('Service unavailable', 503);
      const page = walletApprovalsPageBuilder().with('cursor', null).build();
      mockMoralisApi.getWalletApprovals
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce(rawify(page));

      await expect(target.getApprovals({ chainId, safeAddress })).rejects.toBe(
        error,
      );
      const actual = await target.getApprovals({ chainId, safeAddress });

      expect(actual).toEqual({ approvals: page.result, isComplete: true });
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenCalledTimes(2);
    });

    it('should return a single page as complete', async () => {
      const safeAddress = randomAddress();
      const page = walletApprovalsPageBuilder().with('cursor', null).build();
      mockMoralisApi.getWalletApprovals.mockResolvedValue(rawify(page));

      const actual = await target.getApprovals({ chainId, safeAddress });

      expect(actual).toEqual({ approvals: page.result, isComplete: true });
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenCalledTimes(1);
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenCalledWith({
        chainId,
        safeAddress,
        cursor: null,
        timeoutMilliseconds: expect.any(Number),
      });
    });

    it('should follow the cursor until the last page', async () => {
      const safeAddress = randomAddress();
      const cursor = faker.string.alphanumeric({ length: 40 });
      const first = walletApprovalsPageBuilder().with('cursor', cursor).build();
      const last = walletApprovalsPageBuilder().with('cursor', null).build();
      mockMoralisApi.getWalletApprovals
        .mockResolvedValueOnce(rawify(first))
        .mockResolvedValueOnce(rawify(last));

      const actual = await target.getApprovals({ chainId, safeAddress });

      expect(actual).toEqual({
        approvals: [...first.result, ...last.result],
        isComplete: true,
      });
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenNthCalledWith(2, {
        chainId,
        safeAddress,
        cursor,
        timeoutMilliseconds: expect.any(Number),
      });
    });

    it('should stop at the page cap and mark the result incomplete', async () => {
      const safeAddress = randomAddress();
      mockMoralisApi.getWalletApprovals.mockImplementation(() =>
        Promise.resolve(
          rawify(
            walletApprovalsPageBuilder()
              .with('cursor', faker.string.alphanumeric({ length: 40 }))
              .build(),
          ),
        ),
      );

      const actual = await target.getApprovals({ chainId, safeAddress });

      expect(actual.isComplete).toBe(false);
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenCalledTimes(maxPages);
    });

    it('should return the pages read so far, incomplete, when a later page fails', async () => {
      const safeAddress = randomAddress();
      const first = walletApprovalsPageBuilder()
        .with('cursor', faker.string.alphanumeric({ length: 40 }))
        .build();
      mockMoralisApi.getWalletApprovals
        .mockResolvedValueOnce(rawify(first))
        .mockRejectedValueOnce(new DataSourceError('Service unavailable', 503));

      const actual = await target.getApprovals({ chainId, safeAddress });

      expect(actual).toEqual({ approvals: first.result, isComplete: false });
      expect(mockLoggingService.warn).toHaveBeenCalledTimes(1);
    });

    it('should throw when the first page fails', async () => {
      const safeAddress = randomAddress();
      const error = new DataSourceError('Service unavailable', 503);
      mockMoralisApi.getWalletApprovals.mockRejectedValue(error);

      await expect(target.getApprovals({ chainId, safeAddress })).rejects.toBe(
        error,
      );
    });

    it('should reject a page that does not match the documented shape', async () => {
      const safeAddress = randomAddress();
      mockMoralisApi.getWalletApprovals.mockResolvedValue(
        rawify({ cursor: null, result: [{ token: {}, spender: {} }] }),
      );

      await expect(
        target.getApprovals({ chainId, safeAddress }),
      ).rejects.toBeInstanceOf(ZodError);
    });

    it('should checksum the addresses Moralis returns in lower case', async () => {
      const safeAddress = randomAddress();
      const page = walletApprovalsPageBuilder().with('cursor', null).build();
      mockMoralisApi.getWalletApprovals.mockResolvedValue(
        rawify({
          ...page,
          result: page.result.map((approval) => ({
            token: {
              ...approval.token,
              address: approval.token.address.toLowerCase(),
            },
            spender: {
              ...approval.spender,
              address: approval.spender.address.toLowerCase(),
            },
          })),
        }),
      );

      const actual = await target.getApprovals({ chainId, safeAddress });

      expect(actual.approvals).toEqual(page.result);
    });
  });

  describe('getApprovals deadline', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function delayedPage(
      page: WalletApprovalsPage,
      delayMilliseconds: number,
    ): Promise<Raw<WalletApprovalsPage>> {
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve(rawify(page));
        }, delayMilliseconds);
      });
    }

    it('should give the first page the whole deadline and a later page only what is left', async () => {
      const safeAddress = randomAddress();
      const cursor = faker.string.alphanumeric({ length: 40 });
      const elapsed = faker.number.int({
        min: 1,
        max: moralisTimeoutMilliseconds - 1,
      });
      mockMoralisApi.getWalletApprovals
        .mockReturnValueOnce(
          delayedPage(
            walletApprovalsPageBuilder().with('cursor', cursor).build(),
            elapsed,
          ),
        )
        .mockResolvedValueOnce(
          rawify(walletApprovalsPageBuilder().with('cursor', null).build()),
        );

      const actual = target.getApprovals({ chainId, safeAddress });
      await vi.advanceTimersByTimeAsync(elapsed);

      await expect(actual).resolves.toEqual(
        expect.objectContaining({ isComplete: true }),
      );
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenNthCalledWith(1, {
        chainId,
        safeAddress,
        cursor: null,
        timeoutMilliseconds: moralisTimeoutMilliseconds,
      });
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenNthCalledWith(2, {
        chainId,
        safeAddress,
        cursor,
        timeoutMilliseconds: moralisTimeoutMilliseconds - elapsed,
      });
    });

    it('should return what was read without asking for another page once the deadline is spent', async () => {
      const safeAddress = randomAddress();
      const first = walletApprovalsPageBuilder()
        .with('cursor', faker.string.alphanumeric({ length: 40 }))
        .build();
      mockMoralisApi.getWalletApprovals.mockReturnValueOnce(
        delayedPage(first, moralisTimeoutMilliseconds),
      );

      const actual = target.getApprovals({ chainId, safeAddress });
      await vi.advanceTimersByTimeAsync(moralisTimeoutMilliseconds);

      await expect(actual).resolves.toEqual({
        approvals: first.result,
        isComplete: false,
      });
      expect(mockMoralisApi.getWalletApprovals).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        type: LogType.TokenApprovalsDegradedServe,
        message: 'Token approvals deadline reached, returning partial result',
        chainId,
        safeAddress,
        page: 1,
      });
    });
  });

  describe('getAllowances', () => {
    it('should read every allowance and each token decimals in one multicall', async () => {
      const owner = randomAddress();
      const token = randomAddress();
      const spenders = [randomAddress(), randomAddress()];
      const allowances = [
        faker.number.bigInt({ min: 1n }),
        faker.number.bigInt({ min: 1n }),
      ];
      const decimals = faker.number.int({ min: 0, max: 18 });
      mockMulticall.mockResolvedValue([
        { status: 'success', result: allowances[0] },
        { status: 'success', result: allowances[1] },
        { status: 'success', result: decimals },
      ]);

      const actual = await target.getAllowances({
        chainId,
        owner,
        pairs: spenders.map((spender) => ({ token, spender })),
      });

      expect(actual).toEqual({
        allowances: [
          { token, spender: spenders[0], allowance: allowances[0], decimals },
          { token, spender: spenders[1], allowance: allowances[1], decimals },
        ],
        isComplete: true,
      });
      expect(mockBlockchainApiManager.getUncachedApi).toHaveBeenCalledWith({
        chainId,
        timeoutMilliseconds: rpcTimeoutMilliseconds,
        retryCount: 0,
      });
      expect(mockMulticall).toHaveBeenCalledTimes(1);
      expect(mockMulticall).toHaveBeenCalledWith(
        expect.objectContaining({
          multicallAddress,
          batchSize: multicallBatchSize,
          allowFailure: true,
          contracts: [
            expect.objectContaining({
              address: token,
              functionName: 'allowance',
              args: [owner, spenders[0]],
            }),
            expect.objectContaining({
              address: token,
              functionName: 'allowance',
              args: [owner, spenders[1]],
            }),
            expect.objectContaining({
              address: token,
              functionName: 'decimals',
            }),
          ],
        }),
      );
    });

    it('should return a null allowance and decimals for a call that reverts', async () => {
      const owner = randomAddress();
      const pair = { token: randomAddress(), spender: randomAddress() };
      mockMulticall.mockResolvedValue([
        { status: 'failure', error: revertedCall('allowance') },
        { status: 'failure', error: revertedCall('decimals') },
      ]);

      const actual = await target.getAllowances({
        chainId,
        owner,
        pairs: [pair],
      });

      expect(actual).toEqual({
        allowances: [{ ...pair, allowance: null, decimals: null }],
        isComplete: true,
      });
    });

    it('should map each token decimals to its own pairs when one token read fails', async () => {
      const owner = randomAddress();
      const tokens = [randomAddress(), randomAddress()];
      const pairs = tokens.map((token) => ({
        token,
        spender: randomAddress(),
      }));
      const allowances = [
        faker.number.bigInt({ min: 1n }),
        faker.number.bigInt({ min: 1n }),
      ];
      const decimals = faker.number.int({ min: 0, max: 18 });
      mockMulticall.mockResolvedValue([
        { status: 'success', result: allowances[0] },
        { status: 'failure', error: revertedCall('decimals') },
        { status: 'failure', error: revertedCall('allowance') },
        { status: 'success', result: decimals },
      ]);

      const actual = await target.getAllowances({ chainId, owner, pairs });

      expect(actual).toEqual({
        allowances: [
          { ...pairs[0], allowance: allowances[0], decimals: null },
          { ...pairs[1], allowance: null, decimals },
        ],
        isComplete: true,
      });
    });

    it.each(rpcFailures)(
      'should return no allowances as incomplete without re-reading when the RPC fails a batch with %s',
      async (_, rpcFailure) => {
        const owner = randomAddress();
        const pairs = [{ token: randomAddress(), spender: randomAddress() }];
        const error = failedBatch(rpcFailure());
        mockMulticall.mockResolvedValue([
          { status: 'failure', error },
          { status: 'failure', error },
        ]);

        const actual = await target.getAllowances({ chainId, owner, pairs });

        expect(actual).toEqual({ allowances: [], isComplete: false });
        expect(mockMulticall).toHaveBeenCalledTimes(1);
        expect(mockLoggingService.warn).toHaveBeenCalledWith({
          type: LogType.TokenApprovalsDegradedServe,
          message: 'Failed to read token allowances',
          chainId,
          safeAddress: owner,
          error: error.name,
        });
      },
    );

    it('should re-read a batch one call at a time when one token fails it, leaving only that token unread', async () => {
      const owner = randomAddress();
      const honest = { token: randomAddress(), spender: randomAddress() };
      const hostile = { token: randomAddress(), spender: randomAddress() };
      const allowance = faker.number.bigInt({ min: 1n });
      const decimals = faker.number.int({ min: 0, max: 18 });
      const batchError = failedBatch(
        new BaseError('Transaction creation failed'),
      );
      mockMulticall.mockResolvedValueOnce(
        Array.from({ length: 4 }, () => ({
          status: 'failure',
          error: batchError,
        })),
      );
      let inFlight = 0;
      let maxInFlight = 0;
      mockMulticall.mockImplementation(async ({ contracts: [call] }) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        inFlight--;
        if (call.address === hostile.token) {
          return [{ status: 'failure', error: batchError }];
        }
        return [
          {
            status: 'success',
            result: call.functionName === 'allowance' ? allowance : decimals,
          },
        ];
      });

      const actual = await target.getAllowances({
        chainId,
        owner,
        pairs: [honest, hostile],
      });

      expect(actual).toEqual({
        allowances: [
          { ...honest, allowance, decimals },
          { ...hostile, allowance: null, decimals: null },
        ],
        isComplete: true,
      });
      expect(mockMulticall).toHaveBeenCalledTimes(5);
      expect(mockMulticall).toHaveBeenLastCalledWith({
        multicallAddress,
        allowFailure: true,
        contracts: [
          expect.objectContaining({
            address: hostile.token,
            functionName: 'decimals',
          }),
        ],
      });
      expect(maxInFlight).toBe(Math.min(isolatedReadBatchSize, 4));
    });

    it('should return no allowances as incomplete when every re-read fails too', async () => {
      const owner = randomAddress();
      const pairs = [{ token: randomAddress(), spender: randomAddress() }];
      const error = failedBatch(new BaseError('Transaction creation failed'));
      mockMulticall.mockResolvedValue([
        { status: 'failure', error },
        { status: 'failure', error },
      ]);

      const actual = await target.getAllowances({ chainId, owner, pairs });

      expect(actual).toEqual({ allowances: [], isComplete: false });
      expect(mockMulticall).toHaveBeenCalledTimes(3);
    });

    it('should return no allowances as incomplete when the RPC fails a re-read', async () => {
      const owner = randomAddress();
      const pairs = [
        { token: randomAddress(), spender: randomAddress() },
        { token: randomAddress(), spender: randomAddress() },
      ];
      const error = failedBatch(new BaseError('Transaction creation failed'));
      mockMulticall
        .mockResolvedValueOnce(
          Array.from({ length: 4 }, () => ({ status: 'failure', error })),
        )
        .mockResolvedValueOnce([
          {
            status: 'failure',
            error: failedBatch(
              new TimeoutError({ body: {}, url: faker.internet.url() }),
            ),
          },
        ])
        .mockResolvedValue([
          { status: 'success', result: faker.number.bigInt({ min: 1n }) },
        ]);

      const actual = await target.getAllowances({ chainId, owner, pairs });

      expect(actual).toEqual({ allowances: [], isComplete: false });
      expect(mockMulticall).toHaveBeenCalledTimes(1 + isolatedReadBatchSize);
    });

    it.each(rpcFailures)(
      'should return no allowances as incomplete when the RPC fails one re-read with %s while others succeed',
      async (_, rpcFailure) => {
        const owner = randomAddress();
        const pairs = [
          { token: randomAddress(), spender: randomAddress() },
          { token: randomAddress(), spender: randomAddress() },
        ];
        const batchError = failedBatch(
          new BaseError('Transaction creation failed'),
        );
        mockMulticall.mockResolvedValueOnce(
          Array.from({ length: 4 }, () => ({
            status: 'failure',
            error: batchError,
          })),
        );
        mockMulticall.mockImplementation(({ contracts: [call] }) => {
          if (call.address === pairs[0].token) {
            return [{ status: 'failure', error: failedBatch(rpcFailure()) }];
          }
          return [
            {
              status: 'success',
              result:
                call.functionName === 'allowance'
                  ? faker.number.bigInt({ min: 1n })
                  : faker.number.int({ min: 0, max: 18 }),
            },
          ];
        });

        const actual = await target.getAllowances({ chainId, owner, pairs });

        expect(actual).toEqual({ allowances: [], isComplete: false });
      },
    );

    it('should return no allowances as incomplete when a re-read is rejected outright', async () => {
      const owner = randomAddress();
      const pairs = [
        { token: randomAddress(), spender: randomAddress() },
        { token: randomAddress(), spender: randomAddress() },
      ];
      const batchError = failedBatch(
        new BaseError('Transaction creation failed'),
      );
      mockMulticall.mockResolvedValueOnce(
        Array.from({ length: 4 }, () => ({
          status: 'failure',
          error: batchError,
        })),
      );
      mockMulticall.mockImplementation(({ contracts: [call] }) => {
        if (call.address === pairs[0].token) {
          return Promise.reject(new Error(faker.lorem.sentence()));
        }
        return [{ status: 'success', result: 1n }];
      });

      const actual = await target.getAllowances({ chainId, owner, pairs });

      expect(actual).toEqual({ allowances: [], isComplete: false });
    });

    it('should re-read only the failed batch and keep the results of the batches around it', async () => {
      const owner = randomAddress();
      const [before, failing, after] = Array.from({ length: 3 }, () => ({
        token: randomAddress(),
        spender: randomAddress(),
      }));
      const allowances = Array.from({ length: 3 }, () =>
        faker.number.bigInt({ min: 1n }),
      );
      const decimals = Array.from({ length: 3 }, () =>
        faker.number.int({ min: 0, max: 18 }),
      );
      const batchError = failedBatch(
        new BaseError('Transaction creation failed'),
      );
      mockMulticall.mockResolvedValueOnce([
        { status: 'success', result: allowances[0] },
        { status: 'success', result: decimals[0] },
        { status: 'failure', error: batchError },
        { status: 'failure', error: batchError },
        { status: 'success', result: allowances[2] },
        { status: 'success', result: decimals[2] },
      ]);
      mockMulticall.mockImplementation(({ contracts: [call] }) => [
        {
          status: 'success',
          result:
            call.functionName === 'allowance' ? allowances[1] : decimals[1],
        },
      ]);

      const actual = await target.getAllowances({
        chainId,
        owner,
        pairs: [before, failing, after],
      });

      expect(actual).toEqual({
        allowances: [
          { ...before, allowance: allowances[0], decimals: decimals[0] },
          { ...failing, allowance: allowances[1], decimals: decimals[1] },
          { ...after, allowance: allowances[2], decimals: decimals[2] },
        ],
        isComplete: true,
      });
      expect(mockMulticall).toHaveBeenCalledTimes(3);
      expect(mockMulticall).toHaveBeenNthCalledWith(2, {
        multicallAddress,
        allowFailure: true,
        contracts: [
          expect.objectContaining({
            address: failing.token,
            functionName: 'allowance',
            args: [owner, failing.spender],
          }),
        ],
      });
      expect(mockMulticall).toHaveBeenNthCalledWith(3, {
        multicallAddress,
        allowFailure: true,
        contracts: [
          expect.objectContaining({
            address: failing.token,
            functionName: 'decimals',
          }),
        ],
      });
    });

    it('should keep the batches that succeeded when every re-read of a hostile token fails', async () => {
      const owner = randomAddress();
      const honest = { token: randomAddress(), spender: randomAddress() };
      const hostile = { token: randomAddress(), spender: randomAddress() };
      const allowance = faker.number.bigInt({ min: 1n });
      const decimals = faker.number.int({ min: 0, max: 18 });
      const batchError = failedBatch(
        new BaseError('Transaction creation failed'),
      );
      mockMulticall
        .mockResolvedValueOnce([
          { status: 'success', result: allowance },
          { status: 'success', result: decimals },
          { status: 'failure', error: batchError },
          { status: 'failure', error: batchError },
        ])
        .mockResolvedValue([{ status: 'failure', error: batchError }]);

      const actual = await target.getAllowances({
        chainId,
        owner,
        pairs: [honest, hostile],
      });

      expect(actual).toEqual({
        allowances: [
          { ...honest, allowance, decimals },
          { ...hostile, allowance: null, decimals: null },
        ],
        isComplete: true,
      });
      expect(mockMulticall).toHaveBeenCalledTimes(3);
    });

    it('should not call the chain when there is nothing to read', async () => {
      const actual = await target.getAllowances({
        chainId,
        owner: randomAddress(),
        pairs: [],
      });

      expect(actual).toEqual({ allowances: [], isComplete: true });
      expect(mockBlockchainApiManager.getUncachedApi).not.toHaveBeenCalled();
    });

    it('should return no allowances as incomplete and log when the multicall itself fails', async () => {
      const owner = randomAddress();
      const rpcUrl = `${faker.internet.url()}/${faker.string.alphanumeric(32)}`;
      mockMulticall.mockRejectedValue(
        new Error(`HTTP request failed. URL: ${rpcUrl}`),
      );

      const actual = await target.getAllowances({
        chainId,
        owner,
        pairs: [{ token: randomAddress(), spender: randomAddress() }],
      });

      expect(actual).toEqual({ allowances: [], isComplete: false });
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        type: LogType.TokenApprovalsDegradedServe,
        message: 'Failed to read token allowances',
        chainId,
        safeAddress: owner,
        error: 'Error',
      });
    });
  });

  describe('clearApprovals', () => {
    it('should clear the cached pages on a supported chain', async () => {
      const safeAddress = randomAddress();
      mockMoralisApi.isSupportedChain.mockReturnValue(true);

      await target.clearApprovals({ chainId, safeAddress });

      expect(mockMoralisApi.clearWalletApprovals).toHaveBeenCalledWith({
        chainId,
        safeAddress,
      });
    });

    it('should not touch the cache on an unsupported chain', async () => {
      mockMoralisApi.isSupportedChain.mockReturnValue(false);

      await target.clearApprovals({ chainId, safeAddress: randomAddress() });

      expect(mockMoralisApi.clearWalletApprovals).not.toHaveBeenCalled();
    });
  });

  describe('getAllowances deadline', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should return an incomplete result when the read outlasts the deadline', async () => {
      const owner = randomAddress();
      mockMulticall.mockReturnValue(new Promise(() => {}));

      const actual = target.getAllowances({
        chainId,
        owner,
        pairs: [{ token: randomAddress(), spender: randomAddress() }],
      });
      await vi.advanceTimersByTimeAsync(rpcTimeoutMilliseconds);

      await expect(actual).resolves.toEqual({
        allowances: [],
        isComplete: false,
      });
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        type: LogType.TokenApprovalsDegradedServe,
        message: 'Failed to read token allowances',
        chainId,
        safeAddress: owner,
        error: 'TimeoutError',
      });
    });

    it('should send no more re-reads once the deadline has passed', async () => {
      const owner = randomAddress();
      const token = randomAddress();
      const pairs = Array.from({ length: isolatedReadBatchSize }, () => ({
        token,
        spender: randomAddress(),
      }));
      const batchError = failedBatch(
        new BaseError('Transaction creation failed'),
      );
      mockMulticall.mockResolvedValueOnce(
        Array.from({ length: pairs.length + 1 }, () => ({
          status: 'failure',
          error: batchError,
        })),
      );
      mockMulticall.mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(() => {
              resolve([{ status: 'success', result: 1n }]);
            }, rpcTimeoutMilliseconds);
          }),
      );

      const actual = target.getAllowances({ chainId, owner, pairs });
      await vi.advanceTimersByTimeAsync(rpcTimeoutMilliseconds * 3);

      await expect(actual).resolves.toEqual({
        allowances: [],
        isComplete: false,
      });
      expect(mockMulticall).toHaveBeenCalledTimes(1 + isolatedReadBatchSize);
    });

    it('should stop the deadline timer once the read has finished', async () => {
      mockMulticall.mockResolvedValue([
        { status: 'success', result: faker.number.bigInt({ min: 1n }) },
        { status: 'success', result: faker.number.int({ min: 0, max: 18 }) },
      ]);

      await target.getAllowances({
        chainId,
        owner: randomAddress(),
        pairs: [{ token: randomAddress(), spender: randomAddress() }],
      });

      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
