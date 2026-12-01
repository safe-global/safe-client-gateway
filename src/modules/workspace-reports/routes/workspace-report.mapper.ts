// SPDX-License-Identifier: FSL-1.1-MIT
import { Injectable } from '@nestjs/common';
import type { Balance } from '#/modules/balances/domain/entities/balance.entity';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import type { PortfolioSnapshot } from '#/modules/portfolio/domain/entities/portfolio-snapshot.entity';
import { FiatStringSchema } from '#/modules/portfolio/domain/entities/token-info.entity';
import {
  compareFiat,
  sumFiat,
} from '#/modules/workspace-reports/domain/fiat-decimal';
import {
  SpaceReport,
  SpaceReportAsset,
  SpaceReportSafe,
  type SpaceReportSafeRow,
} from '#/modules/workspace-reports/routes/entities/workspace-report.dto.entity';

/** Maps each source's rows to report assets, totals them and sorts them. */
@Injectable()
export class WorkspaceReportMapper {
  /** The snapshot's tokens and positions on {@link row}'s chain only: one snapshot covers every chain of the address. */
  fromSnapshot(args: {
    row: SpaceReportSafeRow;
    snapshot: PortfolioSnapshot;
  }): SpaceReportSafe {
    const { row, snapshot } = args;
    const tokens = snapshot.tokenBalances
      .filter(({ tokenInfo }) => tokenInfo.chainId === row.chainId)
      .map(
        ({ tokenInfo, balance, balanceFiat, price }) =>
          new SpaceReportAsset({
            kind: 'token',
            protocol: null,
            positionType: null,
            tokenAddress: tokenInfo.address,
            symbol: tokenInfo.symbol,
            name: tokenInfo.name,
            decimals: tokenInfo.decimals,
            logoUri: tokenInfo.logoUri || null,
            balance,
            price: this.toFiat(price),
            value: this.toFiat(balanceFiat),
          }),
      );
    const positions = snapshot.positionBalances.flatMap(({ appInfo, groups }) =>
      groups
        .flatMap(({ items }) => items)
        .filter(({ tokenInfo }) => tokenInfo.chainId === row.chainId)
        .map(
          (position) =>
            new SpaceReportAsset({
              kind: 'position',
              protocol: appInfo.name,
              positionType: position.type,
              tokenAddress: position.tokenInfo.address,
              symbol: position.tokenInfo.symbol,
              name: position.tokenInfo.name,
              decimals: position.tokenInfo.decimals,
              logoUri: position.tokenInfo.logoUri || null,
              balance: position.balance,
              price: null,
              value: this.toFiat(position.balanceFiat),
            }),
        ),
    );
    return this.available({
      row,
      fetchedAt: new Date(snapshot.fetchedAt),
      assets: [...tokens, ...positions],
    });
  }

  /**
   * Transaction Service balances; the native token takes its details from the
   * chain. Zero balances are left out, like Zerion's dust: the Transaction
   * Service always returns the native token, and its zero value comes back
   * unpriced, which would make an empty Safe unknown instead of 0.
   */
  fromBalances(args: {
    row: SpaceReportSafeRow;
    chain: Chain;
    balances: Array<Balance>;
    fetchedAt: Date;
  }): SpaceReportSafe {
    const { nativeCurrency } = args.chain;
    const held = args.balances.filter(({ balance }) => !this.isZero(balance));
    const assets = held.map((balance) => {
      const token = balance.token ?? nativeCurrency;
      return new SpaceReportAsset({
        kind: 'token',
        protocol: null,
        positionType: null,
        tokenAddress: balance.tokenAddress,
        symbol: token.symbol,
        name: token.name,
        decimals: token.decimals,
        logoUri: token.logoUri || null,
        balance: balance.balance,
        price: this.toFiat(balance.fiatConversion),
        value: this.toFiat(balance.fiatBalance),
      });
    });
    return this.available({ row: args.row, fetchedAt: args.fetchedAt, assets });
  }

  unavailable(row: SpaceReportSafeRow): SpaceReportSafe {
    return new SpaceReportSafe({
      ...row,
      status: 'unavailable',
      fetchedAt: null,
      total: null,
      assets: [],
    });
  }

  /**
   * Totals the Safes that could be valued and sorts by total, highest first,
   * then the unpriced ones, unavailable last. Null when there are Safes but none could be valued: a
   * "0" would read as an empty Workspace.
   */
  toReport(args: {
    currency: string;
    generatedAt: Date;
    safes: Array<SpaceReportSafe>;
  }): SpaceReport {
    const totals = args.safes.flatMap(({ total }) =>
      total === null ? [] : [total],
    );
    const isUnvalued = args.safes.length > 0 && totals.length === 0;
    return new SpaceReport({
      currency: args.currency,
      generatedAt: args.generatedAt.toISOString(),
      total: isUnvalued ? null : sumFiat(totals),
      safes: [...args.safes].sort(
        (a, b) =>
          this.compareDescending(a.total, b.total) ||
          Number(a.status === 'unavailable') -
            Number(b.status === 'unavailable'),
      ),
    });
  }

  private available(args: {
    row: SpaceReportSafeRow;
    fetchedAt: Date;
    assets: Array<SpaceReportAsset>;
  }): SpaceReportSafe {
    const values = args.assets.flatMap(({ value }) =>
      value === null ? [] : [value],
    );
    // Holding assets none of which is priced is unknown, not worth 0
    const isUnpriced = args.assets.length > 0 && values.length === 0;
    return new SpaceReportSafe({
      ...args.row,
      status: 'ok',
      fetchedAt: args.fetchedAt.toISOString(),
      total: isUnpriced ? null : sumFiat(values),
      assets: [...args.assets].sort((a, b) =>
        this.compareDescending(a.value, b.value),
      ),
    });
  }

  /** Highest first; null (unpriced or unavailable) last. */
  private compareDescending(a: string | null, b: string | null): number {
    if (a === null || b === null) {
      return Number(a === null) - Number(b === null);
    }
    return compareFiat(b, a);
  }

  /** A raw balance that is not an integer is kept rather than failing the Safe. */
  private isZero(balance: string): boolean {
    try {
      return BigInt(balance) === 0n;
    } catch {
      return false;
    }
  }

  /** A value that is not a plain decimal counts as unpriced rather than failing the Safe. */
  private toFiat(value: string | null | undefined): string | null {
    const result = FiatStringSchema.safeParse(value);
    return result.success ? result.data : null;
  }
}
