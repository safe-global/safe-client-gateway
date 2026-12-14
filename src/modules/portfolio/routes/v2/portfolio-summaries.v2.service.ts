// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { ResolvedSafe } from '#/modules/portfolio/domain/entities/safe-valuation.entity';
import { SafeValuationHelper } from '#/modules/portfolio/domain/helpers/safe-valuation.helper';
import type { PortfolioSummary } from '#/modules/portfolio/routes/v2/entities/portfolio-summary.dto.entity';
import { PortfolioSummaryMapper } from '#/modules/portfolio/routes/v2/portfolio-summary.mapper';
import type { Caip10Address } from '#/validation/entities/schemas/caip-10-addresses.schema';

/**
 * Values each requested Safe from the portfolio snapshot GET /v1/portfolio
 * caches, one Zerion /positions call per wallet and environment, and from the
 * Transaction Service where Zerion cannot.
 */
@Injectable()
export class PortfolioSummariesV2Service {
  private readonly maxSafes: number;
  private readonly currencies: Array<string>;

  constructor(
    private readonly safeValuationHelper: SafeValuationHelper,
    private readonly mapper: PortfolioSummaryMapper,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
  ) {
    this.maxSafes = configurationService.getOrThrow<number>(
      'mappings.safe.maxOverviews',
    );
    this.currencies = configurationService.getOrThrow<Array<string>>(
      'balances.providers.zerion.currencies',
    );
  }

  /**
   * Returns one summary per requested Safe, in request order. A Safe that
   * cannot be resolved, or whose value no source can provide, is logged and
   * left out; the other summaries are still returned.
   *
   * @throws {HttpExceptionNoLog} 400 when the currency is not supported
   */
  async getSummaries(args: {
    safes: ReadonlyArray<Caip10Address>;
    currency: string;
    trusted: boolean;
  }): Promise<Array<PortfolioSummary>> {
    if (!this.currencies.includes(args.currency)) {
      throw new HttpExceptionNoLog(
        `Unsupported currency code: ${args.currency}`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const safes = await this.safeValuationHelper.resolveSafes({
      safes: this.dedupe(args.safes).slice(0, this.maxSafes),
      currency: args.currency,
      trusted: args.trusted,
      source: PortfolioSummariesV2Service.name,
    });
    const settled = await Promise.allSettled(
      safes.map((safe) => this.getSummary(safe)),
    );
    return settled.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : [],
    );
  }

  private dedupe(safes: ReadonlyArray<Caip10Address>): Array<Caip10Address> {
    const unique = new Map<string, Caip10Address>();
    for (const safe of safes) {
      // Caip10AddressesSchema checksums addresses, so equal Safes share a key.
      unique.set(`${safe.chainId}:${safe.address}`, safe);
    }
    return [...unique.values()];
  }

  private async getSummary(safe: ResolvedSafe): Promise<PortfolioSummary> {
    const valuation = await safe.getValuation();
    const target = { chainId: safe.chain.chainId, address: safe.address };
    return valuation.source === 'zerion'
      ? this.mapper.fromSnapshot({ ...target, snapshot: valuation.snapshot })
      : this.mapper.fromBalances({ ...target, balances: valuation.balances });
  }
}
