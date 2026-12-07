// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { type Address, erc20Abi } from 'viem';
import { z } from 'zod';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { IBlockchainApiManager } from '#/domain/interfaces/blockchain-api.manager.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { MoralisApi } from '#/modules/token-approvals/datasources/moralis-api.service';
import type { TokenAllowance } from '#/modules/token-approvals/domain/entities/token-allowance.entity';
import {
  type WalletApproval,
  WalletApprovalsPageSchema,
} from '#/modules/token-approvals/domain/entities/wallet-approval.entity';
import type { WalletApprovals } from '#/modules/token-approvals/domain/entities/wallet-approvals.entity';
import type { ITokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository.interface';

const AllowanceResultSchema = z.object({
  status: z.literal('success'),
  result: z.bigint().nonnegative(),
});

const DecimalsResultSchema = z.object({
  status: z.literal('success'),
  result: z.number().int().nonnegative(),
});

@Injectable()
export class TokenApprovalsRepository implements ITokenApprovalsRepository {
  private readonly maxPages: number;
  private readonly multicallAddress: Address;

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
  }

  isSupportedChain(chainId: string): boolean {
    return this.moralisApi.isSupportedChain(chainId);
  }

  async getApprovals(args: {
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
    pairs: Array<{ token: Address; spender: Address }>;
  }): Promise<Array<TokenAllowance>> {
    if (args.pairs.length === 0) {
      return [];
    }
    const tokens = [...new Set(args.pairs.map(({ token }) => token))];
    const client = await this.blockchainApiManager.getApi(args.chainId);
    const results = await client.multicall({
      multicallAddress: this.multicallAddress,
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
