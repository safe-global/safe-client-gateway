// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import {
  type Address,
  type ContractFunctionParameters,
  erc20Abi,
  type MulticallResponse,
  type PublicClient,
} from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { batched } from '#/domain/common/utils/batch';
import { IBlockchainApiManager } from '#/domain/interfaces/blockchain-api.manager.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { MoralisApi } from '#/modules/token-approvals/datasources/moralis-api.service';
import {
  AllowanceResultSchema,
  DecimalsResultSchema,
} from '#/modules/token-approvals/domain/entities/multicall-result.entity';
import type {
  TokenAllowance,
  TokenAllowancePair,
  TokenAllowances,
} from '#/modules/token-approvals/domain/entities/token-allowance.entity';
import {
  type WalletApproval,
  WalletApprovalsPageSchema,
} from '#/modules/token-approvals/domain/entities/wallet-approval.entity';
import type { WalletApprovals } from '#/modules/token-approvals/domain/entities/wallet-approvals.entity';
import {
  isBatchFailure,
  isInfrastructureFailure,
} from '#/modules/token-approvals/domain/helpers/multicall-failure.helper';
import type { ITokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository.interface';

@Injectable()
export class TokenApprovalsRepository implements ITokenApprovalsRepository {
  private readonly maxPages: number;
  private readonly moralisTimeoutMilliseconds: number;
  private readonly multicallAddress: Address;
  private readonly multicallBatchSize: number;
  private readonly isolatedReadBatchSize: number;
  private readonly rpcTimeoutMilliseconds: number;
  /** Approval reads in progress in this process, by Safe, so concurrent cold requests share one. */
  private readonly inFlightApprovals = new Map<
    string,
    Promise<WalletApprovals>
  >();

  constructor(
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(IBlockchainApiManager)
    private readonly blockchainApiManager: IBlockchainApiManager,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    private readonly moralisApi: MoralisApi,
  ) {
    this.maxPages = this.configurationService.getOrThrow<number>(
      'tokenApprovals.moralis.maxPages',
    );
    this.moralisTimeoutMilliseconds =
      this.configurationService.getOrThrow<number>(
        'tokenApprovals.moralis.timeoutMilliseconds',
      );
    this.multicallAddress = this.configurationService.getOrThrow<Address>(
      'tokenApprovals.multicallAddress',
    );
    this.multicallBatchSize = this.configurationService.getOrThrow<number>(
      'tokenApprovals.multicallBatchSize',
    );
    this.isolatedReadBatchSize = this.configurationService.getOrThrow<number>(
      'tokenApprovals.isolatedReadBatchSize',
    );
    this.rpcTimeoutMilliseconds = this.configurationService.getOrThrow<number>(
      'tokenApprovals.rpcTimeoutMilliseconds',
    );
  }

  isSupportedChain(chainId: string): boolean {
    return this.moralisApi.isSupportedChain(chainId);
  }

  getApprovals(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<WalletApprovals> {
    const key = `${args.chainId}_${args.safeAddress}`;
    const inFlight = this.inFlightApprovals.get(key);
    if (inFlight) {
      return inFlight;
    }
    const pending = this.fetchApprovals(args).finally(() => {
      this.inFlightApprovals.delete(key);
    });
    this.inFlightApprovals.set(key, pending);
    return pending;
  }

  private async fetchApprovals(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<WalletApprovals> {
    const approvals: Array<WalletApproval> = [];
    let cursor: string | null = null;
    // One deadline for every page, so the first page of a wallet Moralis has not indexed yet gets the most time.
    const deadlineAt = Date.now() + this.moralisTimeoutMilliseconds;

    for (let page = 0; page < this.maxPages; page++) {
      const timeoutMilliseconds = deadlineAt - Date.now();
      // Only a later page can find the deadline spent: keep what was read.
      if (timeoutMilliseconds <= 0) {
        this.loggingService.warn({
          type: LogType.TokenApprovalsDegradedServe,
          message: 'Token approvals deadline reached, returning partial result',
          chainId: args.chainId,
          safeAddress: args.safeAddress,
          page,
        });
        return { approvals, isComplete: false };
      }
      try {
        // Each page needs the previous page's cursor, so pages are sequential.
        const raw = await this.moralisApi.getWalletApprovals({
          chainId: args.chainId,
          safeAddress: args.safeAddress,
          cursor,
          timeoutMilliseconds,
        });
        const parsed = WalletApprovalsPageSchema.parse(raw);
        approvals.push(...parsed.result);
        cursor = parsed.cursor;
      } catch (error) {
        if (page === 0) {
          throw error;
        }
        this.loggingService.warn({
          type: LogType.TokenApprovalsDegradedServe,
          message: 'Token approvals page failed, returning partial result',
          chainId: args.chainId,
          safeAddress: args.safeAddress,
          page,
          error: asError(error).message,
        });
        return { approvals, isComplete: false };
      }
      if (!cursor) {
        return { approvals, isComplete: true };
      }
    }

    return { approvals, isComplete: false };
  }

  async getAllowances(args: {
    chainId: string;
    owner: Address;
    pairs: Array<TokenAllowancePair>;
  }): Promise<TokenAllowances> {
    if (args.pairs.length === 0) {
      return { allowances: [], isComplete: true };
    }
    // Bounds the whole read, re-reads included, so the request finishes well inside the proxy timeout.
    const deadline = new AbortController();
    const timer = setTimeout(() => {
      deadline.abort(
        new DOMException('Allowance read deadline exceeded', 'TimeoutError'),
      );
    }, this.rpcTimeoutMilliseconds);
    try {
      const allowances = await Promise.race([
        this.readAllowances({ ...args, signal: deadline.signal }),
        new Promise<never>((_, reject) => {
          deadline.signal.addEventListener(
            'abort',
            () => reject(deadline.signal.reason),
            { once: true },
          );
        }),
      ]);
      return { allowances, isComplete: true };
    } catch (error) {
      this.loggingService.warn({
        type: LogType.TokenApprovalsDegradedServe,
        message: 'Failed to read token allowances',
        chainId: args.chainId,
        safeAddress: args.owner,
        // viem's message embeds the RPC URL, which can carry the provider key.
        error: asError(error).name,
      });
      return { allowances: [], isComplete: false };
    } finally {
      clearTimeout(timer);
    }
  }

  private async readAllowances(args: {
    chainId: string;
    owner: Address;
    pairs: Array<TokenAllowancePair>;
    signal: AbortSignal;
  }): Promise<Array<TokenAllowance>> {
    const pairsByToken = new Map<Address, Array<TokenAllowancePair>>();
    for (const pair of args.pairs) {
      pairsByToken.set(pair.token, [
        ...(pairsByToken.get(pair.token) ?? []),
        pair,
      ]);
    }
    const tokenPairs = [...pairsByToken.values()];
    // Uncached so a revoke shows at once; one attempt per call.
    const client = await this.blockchainApiManager.getUncachedApi({
      chainId: args.chainId,
      timeoutMilliseconds: this.rpcTimeoutMilliseconds,
      retryCount: 0,
    });
    // Each token's decimals call follows its own allowance calls, so a token that fails its batch takes few others with it.
    const contracts = tokenPairs.flatMap((pairs) => [
      ...pairs.map(({ token, spender }) => ({
        address: token,
        abi: erc20Abi,
        functionName: 'allowance' as const,
        args: [args.owner, spender] as const,
      })),
      {
        address: pairs[0].token,
        abi: erc20Abi,
        functionName: 'decimals' as const,
      },
    ]);
    const results: Array<MulticallResponse> = await client.multicall({
      multicallAddress: this.multicallAddress,
      batchSize: this.multicallBatchSize,
      allowFailure: true,
      contracts,
    });
    await this.isolateFailedBatches({
      client,
      contracts,
      results,
      signal: args.signal,
    });

    let offset = 0;
    return tokenPairs.flatMap((pairs) => {
      const start = offset;
      offset += pairs.length + 1;
      const decimals = DecimalsResultSchema.safeParse(
        results[start + pairs.length],
      );
      return pairs.map(({ token, spender }, i) => {
        const allowance = AllowanceResultSchema.safeParse(results[start + i]);
        return {
          token,
          spender,
          allowance: allowance.success ? allowance.data.result : null,
          decimals: decimals.success ? decimals.data.result : null,
        };
      });
    });
  }

  /** One token's code (huge return data, gas burn) can fail its whole aggregate3 batch, so re-read that batch a call at a time. */
  private async isolateFailedBatches(args: {
    client: PublicClient;
    contracts: Array<ContractFunctionParameters>;
    results: Array<MulticallResponse>;
    signal: AbortSignal;
  }): Promise<void> {
    const failed = args.results.flatMap((result, index) =>
      isBatchFailure(result) ? [index] : [],
    );
    if (failed.length === 0) {
      return;
    }
    const infrastructureFailure = failed
      .map((index) => args.results[index])
      .find(
        (result) =>
          result.status === 'failure' && isInfrastructureFailure(result.error),
      );
    if (infrastructureFailure?.status === 'failure') {
      throw infrastructureFailure.error;
    }

    const rpc: { failure?: Error } = {};
    const settled = await batched(
      failed,
      this.isolatedReadBatchSize,
      async (index): Promise<MulticallResponse> => {
        args.signal.throwIfAborted();
        // Once the RPC has failed a re-read, the rest would only wait on it too.
        if (rpc.failure) {
          throw rpc.failure;
        }
        const read = await this.readCall({
          client: args.client,
          contract: args.contracts[index],
        });
        if (read.status === 'failure' && isInfrastructureFailure(read.error)) {
          rpc.failure = read.error;
        }
        return read;
      },
    );
    if (rpc.failure) {
      throw rpc.failure;
    }
    const reads = settled.map(
      (result): MulticallResponse =>
        result.status === 'fulfilled'
          ? result.value
          : {
              status: 'failure',
              error: asError(result.reason),
              result: undefined,
            },
    );
    // Only a read where nothing at all succeeded points at the RPC rather than a token.
    const [first] = reads;
    if (
      failed.length === args.results.length &&
      reads.every(isBatchFailure) &&
      first.status === 'failure'
    ) {
      throw first.error;
    }
    failed.forEach((index, i) => {
      args.results[index] = reads[i];
    });
  }

  private async readCall(args: {
    client: PublicClient;
    contract: ContractFunctionParameters;
  }): Promise<MulticallResponse> {
    try {
      const [result] = await args.client.multicall({
        multicallAddress: this.multicallAddress,
        allowFailure: true,
        contracts: [args.contract],
      });
      return result;
    } catch (error) {
      return { status: 'failure', error: asError(error), result: undefined };
    }
  }

  async clearApprovals(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<void> {
    if (!this.moralisApi.isSupportedChain(args.chainId)) {
      return;
    }
    await this.moralisApi.clearWalletApprovals(args);
  }
}
