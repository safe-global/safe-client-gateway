// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { type Address, ContractFunctionExecutionError, erc20Abi } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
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
import type { ITokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository.interface';

@Injectable()
export class TokenApprovalsRepository implements ITokenApprovalsRepository {
  private readonly maxPages: number;
  private readonly multicallAddress: Address;
  private readonly multicallBatchSize: number;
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
    this.multicallAddress = this.configurationService.getOrThrow<Address>(
      'tokenApprovals.multicallAddress',
    );
    this.multicallBatchSize = this.configurationService.getOrThrow<number>(
      'tokenApprovals.multicallBatchSize',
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

    for (let page = 0; page < this.maxPages; page++) {
      try {
        // Each page needs the previous page's cursor, so pages are sequential.
        const raw = await this.moralisApi.getWalletApprovals({
          chainId: args.chainId,
          safeAddress: args.safeAddress,
          cursor,
        });
        const parsed = WalletApprovalsPageSchema.parse(raw);
        approvals.push(...parsed.result);
        cursor = parsed.cursor;
      } catch (error) {
        if (page === 0) {
          throw error;
        }
        this.loggingService.warn({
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
    try {
      const allowances = await this.readAllowances(args);
      return { allowances, isComplete: true };
    } catch (error) {
      this.loggingService.warn({
        message: 'Failed to read token allowances',
        chainId: args.chainId,
        safeAddress: args.owner,
        // viem's message embeds the RPC URL, which can carry the provider key.
        error: asError(error).name,
      });
      return { allowances: [], isComplete: false };
    }
  }

  private async readAllowances(args: {
    chainId: string;
    owner: Address;
    pairs: Array<TokenAllowancePair>;
  }): Promise<Array<TokenAllowance>> {
    const tokens = [...new Set(args.pairs.map(({ token }) => token))];
    // Uncached so a revoke shows at once; one attempt, bounded by the RPC timeout.
    const client = await this.blockchainApiManager.getUncachedApi({
      chainId: args.chainId,
      timeoutMilliseconds: this.rpcTimeoutMilliseconds,
      retryCount: 0,
    });
    const results = await client.multicall({
      multicallAddress: this.multicallAddress,
      batchSize: this.multicallBatchSize,
      allowFailure: true,
      contracts: [
        ...args.pairs.map(({ token, spender }) => ({
          address: token,
          abi: erc20Abi,
          functionName: 'allowance' as const,
          args: [args.owner, spender] as const,
        })),
        ...tokens.map((token) => ({
          address: token,
          abi: erc20Abi,
          functionName: 'decimals' as const,
        })),
      ],
    });

    // A batch that never reached the chain fails each call with the aggregate3 error.
    const unreadable = results.find(
      (result) =>
        result.status === 'failure' &&
        !(
          result.error instanceof ContractFunctionExecutionError &&
          result.error.functionName !== 'aggregate3'
        ),
    );
    if (unreadable?.status === 'failure') {
      throw unreadable.error;
    }

    const decimalsByToken = new Map(
      tokens.map((token, i) => {
        const decimals = DecimalsResultSchema.safeParse(
          results[args.pairs.length + i],
        );
        return [token, decimals.success ? decimals.data.result : null];
      }),
    );

    return args.pairs.map(({ token, spender }, i) => {
      const allowance = AllowanceResultSchema.safeParse(results[i]);
      return {
        token,
        spender,
        allowance: allowance.success ? allowance.data.result : null,
        decimals: decimalsByToken.get(token) ?? null,
      };
    });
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
