// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { SafeValuation } from '#/modules/portfolio/domain/entities/safe-valuation.entity';
import { SafeValuationHelper } from '#/modules/portfolio/domain/helpers/safe-valuation.helper';
import {
  sumFiatBalances,
  sumPortfolioRows,
} from '#/modules/portfolio/domain/portfolio-totals';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import { SafeOverview } from '#/modules/safe/routes/entities/safe-overview.entity';
import { AddressInfo } from '#/routes/common/entities/address-info.entity';
import type { Caip10Address } from '#/validation/entities/schemas/caip-10-addresses.schema';

@Injectable()
export class SafesV2Service {
  private readonly maxOverviews: number;

  constructor(
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    private readonly safeValuationHelper: SafeValuationHelper,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {
    this.maxOverviews = configurationService.getOrThrow(
      'mappings.safe.maxOverviews',
    );
  }

  async getSafeOverview(args: {
    currency: string;
    addresses: ReadonlyArray<Caip10Address>;
    trusted: boolean;
    walletAddress?: Address;
  }): Promise<Array<SafeOverview>> {
    const resolvedSafes = await this.safeValuationHelper.resolveSafes({
      safes: args.addresses.slice(0, this.maxOverviews),
      currency: args.currency,
      trusted: args.trusted,
      source: SafesV2Service.name,
    });

    const settledOverviews = await Promise.allSettled(
      resolvedSafes.map(async ({ chain, safe, getValuation }) => {
        const [valuation, queue] = await Promise.all([
          getValuation(),
          this.safeRepository.getTransactionQueue({
            chainId: chain.chainId,
            safe,
          }),
        ]);

        const awaitingConfirmation = args.walletAddress
          ? this.computeAwaitingConfirmation({
              transactions: queue.results,
              walletAddress: args.walletAddress,
            })
          : null;

        return new SafeOverview(
          new AddressInfo(safe.address),
          chain.chainId,
          safe.threshold,
          safe.owners.map((ownerAddress) => new AddressInfo(ownerAddress)),
          this.getFiatTotal({ chainId: chain.chainId, valuation }),
          queue.count ?? 0,
          awaitingConfirmation,
        );
      }),
    );

    const safeOverviews: Array<SafeOverview> = [];

    for (const safeOverview of settledOverviews) {
      if (safeOverview.status === 'rejected') {
        this.loggingService.warn(
          `Error while getting Safe overview: ${asError(safeOverview.reason)} `,
        );
      } else if (safeOverview.status === 'fulfilled') {
        safeOverviews.push(safeOverview.value);
      }
    }

    return safeOverviews;
  }

  private getFiatTotal(args: {
    chainId: string;
    valuation: SafeValuation;
  }): string {
    if (args.valuation.source === 'tx_service') {
      return sumFiatBalances(
        args.valuation.balances.map(({ fiatBalance }) => fiatBalance),
      );
    }
    // The chain is on Zerion, so having no rows there means holding nothing.
    return (
      sumPortfolioRows(args.valuation.snapshot).byChain[args.chainId] ?? '0'
    );
  }

  private computeAwaitingConfirmation(args: {
    transactions: Array<MultisigTransaction>;
    walletAddress: Address;
  }): number {
    return args.transactions.reduce(
      (acc, { confirmationsRequired, confirmations }) => {
        const isConfirmed =
          !!confirmations && confirmations.length >= confirmationsRequired;
        const isSignable = !(
          isConfirmed ||
          confirmations?.some((confirmation) => {
            return confirmation.owner === args.walletAddress;
          })
        );
        if (isSignable) {
          return acc + 1;
        }
        return acc;
      },
      0,
    );
  }
}
