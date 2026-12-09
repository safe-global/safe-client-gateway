// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import uniqBy from 'lodash/uniqBy';
import type { Address } from 'viem';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import { ITokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository.interface';
import type {
  TokenApproval,
  TokenApprovals,
} from '#/modules/token-approvals/routes/entities/token-approvals.dto.entity';

function getPairKey(token: Address, spender: Address): string {
  return `${token}_${spender}`;
}

@Injectable()
export class TokenApprovalsService {
  constructor(
    @Inject(ITokenApprovalsRepository)
    private readonly tokenApprovalsRepository: ITokenApprovalsRepository,
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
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
    // Only real Safes reach the paid provider.
    const isSafe = await this.safeRepository.isSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    if (!isSafe) {
      throw new HttpExceptionNoLog('Safe not found', HttpStatus.NOT_FOUND);
    }

    const { approvals, isComplete } =
      await this.tokenApprovalsRepository.getApprovals(args);
    const uniqueApprovals = uniqBy(approvals, ({ token, spender }) =>
      getPairKey(token.address, spender.address),
    );
    if (uniqueApprovals.length === 0) {
      return { results: [], isComplete };
    }

    const { allowances, isComplete: isAllowancesComplete } =
      await this.tokenApprovalsRepository.getAllowances({
        chainId: args.chainId,
        owner: args.safeAddress,
        pairs: uniqueApprovals.map(({ token, spender }) => ({
          token: token.address,
          spender: spender.address,
        })),
      });

    const allowancesByPair = new Map(
      allowances.map((allowance) => [
        getPairKey(allowance.token, allowance.spender),
        allowance,
      ]),
    );
    const results = uniqueApprovals.flatMap(
      (approval): Array<TokenApproval> => {
        const read = allowancesByPair.get(
          getPairKey(approval.token.address, approval.spender.address),
        );
        // Revoked, fully spent, reverted or non-ERC-20: nothing to show.
        if (!read?.allowance) {
          return [];
        }
        return [
          {
            token: {
              address: approval.token.address,
              name: approval.token.name,
              symbol: approval.token.symbol,
              decimals: read.decimals,
              logoUri: approval.token.logo,
              possibleSpam: approval.token.possible_spam,
            },
            spender: {
              address: approval.spender.address,
              entity: approval.spender.entity,
              addressLabel: approval.spender.address_label,
              entityLogoUri: approval.spender.entity_logo,
            },
            allowance: read.allowance.toString(),
          },
        ];
      },
    );

    return { results, isComplete: isComplete && isAllowancesComplete };
  }
}
