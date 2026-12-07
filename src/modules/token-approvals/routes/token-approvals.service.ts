// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import type { TokenAllowance } from '#/modules/token-approvals/domain/entities/token-allowance.entity';
import type { WalletApproval } from '#/modules/token-approvals/domain/entities/wallet-approval.entity';
import { ITokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository.interface';
import type {
  TokenApproval,
  TokenApprovals,
} from '#/modules/token-approvals/routes/entities/token-approvals.dto.entity';

@Injectable()
export class TokenApprovalsService {
  constructor(
    @Inject(ITokenApprovalsRepository)
    private readonly tokenApprovalsRepository: ITokenApprovalsRepository,
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {}

  async getTokenApprovals(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<TokenApprovals> {
    if (!this.tokenApprovalsRepository.isSupportedChain(args.chainId)) {
      throw new HttpExceptionNoLog(
        `Token approvals are not supported on chain ${args.chainId}`,
        HttpStatus.BAD_REQUEST,
      );
    }
    // Only real Safes reach the paid provider (IR-59).
    const isSafe = await this.safeRepository.isSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    if (!isSafe) {
      throw new HttpExceptionNoLog('Safe not found', HttpStatus.NOT_FOUND);
    }

    const { approvals, isComplete } =
      await this.tokenApprovalsRepository.getApprovals(args);
    const uniqueApprovals = this.dedupe(approvals);
    if (uniqueApprovals.length === 0) {
      return { results: [], isComplete };
    }

    let allowances: Array<TokenAllowance>;
    try {
      allowances = await this.tokenApprovalsRepository.getAllowances({
        chainId: args.chainId,
        owner: args.safeAddress,
        pairs: uniqueApprovals.map(({ token, spender }) => ({
          token: token.address,
          spender: spender.address,
        })),
      });
    } catch (error) {
      this.loggingService.warn({
        message: 'Failed to read token allowances',
        chainId: args.chainId,
        safeAddress: args.safeAddress,
        error: asError(error).message,
      });
      return { results: [], isComplete: false };
    }

    const results = uniqueApprovals.flatMap(
      (approval, i): Array<TokenApproval> => {
        const { allowance, decimals } = allowances[i];
        // Revoked, fully spent, reverted or non-ERC-20: nothing to show.
        if (allowance === null || allowance === BigInt(0)) {
          return [];
        }
        return [
          {
            token: {
              address: approval.token.address,
              name: approval.token.name,
              symbol: approval.token.symbol,
              decimals,
              logoUri: approval.token.logo,
              possibleSpam: approval.token.possible_spam,
            },
            spender: {
              address: approval.spender.address,
              name: approval.spender.entity ?? approval.spender.address_label,
            },
            allowance: allowance.toString(),
          },
        ];
      },
    );

    return { results, isComplete };
  }

  private dedupe(approvals: Array<WalletApproval>): Array<WalletApproval> {
    const byPair = new Map<string, WalletApproval>();
    for (const approval of approvals) {
      const key = `${approval.token.address}_${approval.spender.address}`;
      if (!byPair.has(key)) {
        byPair.set(key, approval);
      }
    }
    return [...byPair.values()];
  }
}
