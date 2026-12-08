// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { otherChainIdBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { appBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-balance.builder';
import { appPositionBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position.builder';
import { appPositionGroupBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position-group.builder';
import { tokenBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-balance.builder';
import { tokenInfoBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-info.builder';
import {
  sumDecimalStrings,
  sumFiatBalances,
  sumPortfolioRows,
} from '#/modules/portfolio/domain/portfolio-totals';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';

describe('sumDecimalStrings', () => {
  it('adds without float error', () => {
    expect(sumDecimalStrings(['0.1', '0.2'])).toBe('0.3');
  });

  it('subtracts negative values such as debt', () => {
    expect(sumDecimalStrings(['100.5', '-40.25'])).toBe('60.25');
  });

  it('counts a missing value as 0', () => {
    expect(sumDecimalStrings(['12', undefined])).toBe('12');
  });

  it('returns 0 for no values', () => {
    expect(sumDecimalStrings([])).toBe('0');
  });

  it('keeps values beyond the range of a safe Number', () => {
    expect(
      sumDecimalStrings(['9007199254740993', '0.000000000000000001']),
    ).toBe('9007199254740993.000000000000000001');
  });

  it('rounds digits beyond 18 decimals', () => {
    expect(sumDecimalStrings(['0.1234567890123456789'])).toBe(
      '0.123456789012345679',
    );
  });

  it('throws on a value that is not a decimal string', () => {
    expect(() => sumDecimalStrings(['1e-7'])).toThrow(
      'is not a valid decimal number',
    );
  });
});

describe('sumFiatBalances', () => {
  it('adds without float error', () => {
    expect(sumFiatBalances(['0.1', '0.2'])).toBe('0.3');
  });

  it('counts null and a non-numeric value as 0', () => {
    expect(sumFiatBalances(['5', null, 'n/a'])).toBe('5');
  });

  it('converts a value in exponent notation', () => {
    expect(sumFiatBalances(['1E-7', '1'])).toBe('1.0000001');
  });
});

describe('sumPortfolioRows', () => {
  const chainId = faker.string.numeric(3);
  const otherChainId = otherChainIdBuilder(chainId);

  function token(args: { chainId: string; balanceFiat?: string }) {
    return tokenBalanceBuilder()
      .with(
        'tokenInfo',
        tokenInfoBuilder().with('chainId', args.chainId).build(),
      )
      .with('balanceFiat', args.balanceFiat)
      .build();
  }

  function app(args: { chainId: string; type: string; balanceFiat: string }) {
    const position = appPositionBuilder()
      .with(
        'tokenInfo',
        tokenInfoBuilder().with('chainId', args.chainId).build(),
      )
      .with('type', args.type)
      .with('balanceFiat', args.balanceFiat)
      .build();
    return appBalanceBuilder()
      .with('groups', [
        appPositionGroupBuilder().with('items', [position]).build(),
      ])
      .build();
  }

  it('sums tokens and positions exactly, per chain and per type', () => {
    const totals = sumPortfolioRows({
      tokenBalances: [
        token({ chainId, balanceFiat: '0.1' }),
        token({ chainId: otherChainId, balanceFiat: '0.2' }),
      ],
      positionBalances: [
        app({
          chainId: otherChainId,
          type: PositionType.loan,
          balanceFiat: '-0.2',
        }),
      ],
    });

    expect(totals).toEqual({
      total: '0.1',
      byChain: { [chainId]: '0.1', [otherChainId]: '0' },
      byType: { [PositionType.wallet]: '0.3', [PositionType.loan]: '-0.2' },
    });
  });

  it('counts a row without a value as 0 and still lists its chain and type', () => {
    const totals = sumPortfolioRows({
      tokenBalances: [token({ chainId, balanceFiat: undefined })],
      positionBalances: [],
    });

    expect(totals).toEqual({
      total: '0',
      byChain: { [chainId]: '0' },
      byType: { [PositionType.wallet]: '0' },
    });
  });

  it('has no chain or type for an empty portfolio', () => {
    expect(
      sumPortfolioRows({ tokenBalances: [], positionBalances: [] }),
    ).toEqual({ total: '0', byChain: {}, byType: {} });
  });
});
