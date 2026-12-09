// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import uniqBy from 'lodash/uniqBy';
import type { Address } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { batched } from '#/domain/common/utils/batch';
import { DataSourceError } from '#/domain/errors/data-source.error';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import { ITokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository.interface';
import type {
  TokenApproval,
  TokenApprovals,
} from '#/modules/token-approvals/routes/entities/token-approvals.dto.entity';
import { ITokenRepository } from '#/modules/tokens/domain/token.repository.interface';

function getPairKey(token: Address, spender: Address): string {
  return `${token}_${spender}`;
}

@Injectable()
export class TokenApprovalsService {
  private readonly logoBatchSize: number;

  constructor(
    @Inject(ITokenApprovalsRepository)
    private readonly tokenApprovalsRepository: ITokenApprovalsRepository,
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    @Inject(ITokenRepository)
    private readonly tokenRepository: ITokenRepository,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
  ) {
    this.logoBatchSize = this.configurationService.getOrThrow<number>(
      'tokenApprovals.logoBatchSize',
    );
  }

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

    const [{ allowances, isComplete: isAllowancesComplete }, logoUris] =
      await Promise.all([
        this.tokenApprovalsRepository.getAllowances({
          chainId: args.chainId,
          owner: args.safeAddress,
          pairs: uniqueApprovals.map(({ token, spender }) => ({
            token: token.address,
            spender: spender.address,
          })),
        }),
        this.getLogoUris({
          chainId: args.chainId,
          tokens: uniqueApprovals.map(({ token }) => token.address),
        }),
      ]);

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
              logoUri:
                logoUris.get(approval.token.address) ?? approval.token.logo,
              possibleSpam: approval.token.possible_spam,
            },
            spender: {
              address: approval.spender.address,
              name: approval.spender.entity ?? approval.spender.address_label,
            },
            allowance: read.allowance.toString(),
          },
        ];
      },
    );

    return { results, isComplete: isComplete && isAllowancesComplete };
  }

  /** Logos of the tokens the Transaction Service knows, the ones the rest of the app shows. */
  private async getLogoUris(args: {
    chainId: string;
    tokens: Array<Address>;
  }): Promise<Map<Address, string>> {
    const addresses = [...new Set(args.tokens)];
    const settled = await batched(addresses, this.logoBatchSize, (address) =>
      this.tokenRepository.getToken({ chainId: args.chainId, address }),
    );
    const logoUris = new Map<Address, string>();
    // A token the service does not know, or a failed lookup, falls back to the provider's logo.
    settled.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        logoUris.set(addresses[index], result.value.logoUri);
      } else if (
        !(
          result.reason instanceof DataSourceError && result.reason.code === 404
        )
      ) {
        this.loggingService.warn({
          type: LogType.TokenApprovalsDegradedServe,
          message: 'Token logo lookup failed, using the provider logo',
          chainId: args.chainId,
          tokenAddress: addresses[index],
          error: asError(result.reason).message,
        });
      }
    });
    return logoUris;
  }
}
