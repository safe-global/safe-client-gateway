// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { getNumberString } from '#/domain/common/utils/utils';
import { balanceBuilder } from '#/modules/balances/domain/entities/__tests__/balance.builder';
import { balanceTokenBuilder } from '#/modules/balances/domain/entities/__tests__/balance.token.builder';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import {
  holdingsFromBalances,
  holdingsFromPortfolio,
} from '#/modules/month-end-balances/domain/fetching/month-end-holdings.mapper';
import { appBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-balance.builder';
import { appPositionBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position.builder';
import { appPositionGroupBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position-group.builder';
import { portfolioSnapshotBuilder } from '#/modules/portfolio/domain/entities/__tests__/portfolio-snapshot.builder';
import { tokenBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-balance.builder';
import { tokenInfoBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-info.builder';
import {
  sumDecimalStrings,
  sumFiatBalances,
} from '#/modules/portfolio/domain/portfolio-totals';
import { PortfolioSummaryMapper } from '#/modules/portfolio/routes/v2/portfolio-summary.mapper';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';

const exactSum = (...values: Array<number>): string =>
  sumDecimalStrings(values.map((value) => getNumberString(value)));

const fiat = (): number => faker.number.int({ min: 1, max: 1_000_000 }) / 100;

describe('PortfolioSummaryMapper', () => {
  const mapper = new PortfolioSummaryMapper();
  const address = getAddress(faker.finance.ethereumAddress());
  const [chainId, otherChainId] = faker.helpers.uniqueArray(
    () => faker.string.numeric({ length: { min: 1, max: 8 } }),
    2,
  );

  const token = (args: { chainId: string; value?: number }) =>
    tokenBalanceBuilder()
      .with(
        'tokenInfo',
        tokenInfoBuilder().with('chainId', args.chainId).build(),
      )
      .with(
        'balanceFiat',
        args.value === undefined ? undefined : getNumberString(args.value),
      )
      .build();

  const position = (args: { chainId: string; type: string; value: number }) =>
    appPositionBuilder()
      .with(
        'tokenInfo',
        tokenInfoBuilder().with('chainId', args.chainId).build(),
      )
      .with('type', args.type)
      .with('balanceFiat', getNumberString(args.value))
      .build();

  describe('fromSnapshot', () => {
    it('sums every token and position row per chain and per type', () => {
      const [walletHere, walletThere, deposit, loan] = [
        fiat(),
        fiat(),
        fiat(),
        -fiat(),
      ];
      const snapshot = portfolioSnapshotBuilder()
        .with('tokenBalances', [
          token({ chainId, value: walletHere }),
          token({ chainId: otherChainId, value: walletThere }),
          token({ chainId }),
        ])
        .with('positionBalances', [
          appBalanceBuilder()
            .with('groups', [
              appPositionGroupBuilder()
                .with('items', [
                  position({
                    chainId,
                    type: PositionType.deposit,
                    value: deposit,
                  }),
                  position({ chainId, type: PositionType.loan, value: loan }),
                ])
                .build(),
            ])
            .build(),
        ])
        .build();

      const result = mapper.fromSnapshot({ chainId, address, snapshot });

      expect(result).toEqual({
        chainId,
        address,
        fiatTotal: exactSum(walletHere, deposit, loan),
        source: 'zerion',
        snapshot: {
          fiatTotal: exactSum(walletHere, walletThere, deposit, loan),
          fiatTotalByChain: {
            [chainId]: exactSum(walletHere, deposit, loan),
            [otherChainId]: getNumberString(walletThere),
          },
          fiatTotalByType: {
            [PositionType.wallet]: exactSum(walletHere, walletThere),
            [PositionType.deposit]: getNumberString(deposit),
            [PositionType.loan]: getNumberString(loan),
          },
          updatedAt: new Date(snapshot.fetchedAt),
          expiresAt: new Date(snapshot.expiresAt),
        },
      });
    });

    it('values a chain without rows at 0', () => {
      const snapshot = portfolioSnapshotBuilder()
        .with('tokenBalances', [
          token({ chainId: otherChainId, value: fiat() }),
        ])
        .with('positionBalances', [])
        .build();

      const result = mapper.fromSnapshot({ chainId, address, snapshot });

      expect(result.fiatTotal).toBe('0');
      expect(result.source).toBe('zerion');
    });
  });

  describe('fromBalances', () => {
    it('sums the priced balances, skipping unpriced and malformed ones', () => {
      const [first, second] = [fiat(), fiat()];
      const balances = [
        balanceBuilder().with('fiatBalance', getNumberString(first)).build(),
        balanceBuilder().with('fiatBalance', getNumberString(second)).build(),
        balanceBuilder().with('fiatBalance', null).build(),
        balanceBuilder().with('fiatBalance', faker.string.alpha(8)).build(),
      ];

      const result = mapper.fromBalances({ chainId, address, balances });

      expect(result).toEqual({
        chainId,
        address,
        fiatTotal: exactSum(first, second),
        source: 'tx_service',
        snapshot: null,
      });
    });
  });
});

describe('PortfolioSummaryMapper and the month end holdings', () => {
  const mapper = new PortfolioSummaryMapper();
  const address = getAddress(faker.finance.ethereumAddress());
  const [chainId, otherChainId] = faker.helpers.uniqueArray(
    () => faker.string.numeric({ length: { min: 1, max: 8 } }),
    2,
  );

  const token = (args: { chainId: string; balanceFiat: string }) =>
    tokenBalanceBuilder()
      .with(
        'tokenInfo',
        tokenInfoBuilder().with('chainId', args.chainId).build(),
      )
      .with('balance', faker.string.numeric({ length: { min: 1, max: 30 } }))
      .with('balanceFiat', args.balanceFiat)
      .build();

  const app = (args: { type: string; balanceFiat: string }) =>
    appBalanceBuilder()
      .with('groups', [
        appPositionGroupBuilder()
          .with('items', [
            appPositionBuilder()
              .with('type', args.type)
              .with(
                'tokenInfo',
                tokenInfoBuilder().with('chainId', chainId).build(),
              )
              .with(
                'balance',
                faker.string.numeric({ length: { min: 1, max: 30 } }),
              )
              .with('balanceFiat', args.balanceFiat)
              .build(),
          ])
          .build(),
      ])
      .build();

  it('sums the holdings of a snapshot to the total the Workspace pages show', () => {
    const snapshot = portfolioSnapshotBuilder()
      .with('tokenBalances', [
        token({ chainId, balanceFiat: '0.1' }),
        token({ chainId, balanceFiat: '0.2' }),
        token({ chainId: otherChainId, balanceFiat: '7' }),
      ])
      .with('positionBalances', [
        app({
          type: PositionType.deposit,
          balanceFiat: '10.000000000000000001',
        }),
        app({ type: PositionType.loan, balanceFiat: '-3' }),
      ])
      .build();

    const holdings = holdingsFromPortfolio({ portfolio: snapshot, chainId });
    const summary = mapper.fromSnapshot({ chainId, address, snapshot });

    expect(sumFiatBalances(holdings.map(({ value }) => value))).toBe(
      summary.fiatTotal,
    );
  });

  it('sums the holdings of balances to the total the Workspace pages show', () => {
    const balances = ['0.1', '0.2', null, '1000000.000000000000000001'].map(
      (fiatBalance) =>
        balanceBuilder()
          .with('token', balanceTokenBuilder().with('decimals', 18).build())
          .with('fiatBalance', fiatBalance)
          .build(),
    );
    const chain = chainBuilder().with('chainId', chainId).build();

    const holdings = holdingsFromBalances({ balances, chain });
    const summary = mapper.fromBalances({ chainId, address, balances });

    expect(sumFiatBalances(holdings.map(({ value }) => value))).toBe(
      summary.fiatTotal,
    );
  });
});
