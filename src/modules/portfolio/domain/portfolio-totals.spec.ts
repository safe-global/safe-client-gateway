// SPDX-License-Identifier: FSL-1.1-MIT
import { appBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-balance.builder';
import { appPositionBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position.builder';
import { appPositionGroupBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position-group.builder';
import { tokenBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-balance.builder';
import { tokenInfoBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-info.builder';
import {
  sumDecimalStrings,
  sumDecimalStringsBy,
  sumFiatBalances,
  sumPortfolioRows,
} from '#/modules/portfolio/domain/portfolio-totals';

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

describe('sumDecimalStringsBy', () => {
  it('sums each group exactly, in the order the groups first appear', () => {
    const items = [
      { group: 'b', value: '0.1' },
      { group: 'a', value: '1' },
      { group: 'b', value: '0.2' },
      { group: 'a', value: undefined },
    ];

    const sums = sumDecimalStringsBy({
      items,
      getGroup: ({ group }) => group,
      getValue: ({ value }) => value,
    });

    expect([...sums]).toStrictEqual([
      ['b', '0.3'],
      ['a', '1'],
    ]);
  });

  it('has no group for no items', () => {
    const sums = sumDecimalStringsBy({
      items: [],
      getGroup: String,
      getValue: String,
    });

    expect(sums.size).toBe(0);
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
  function token(chainId: string, balanceFiat: string) {
    return tokenBalanceBuilder()
      .with('tokenInfo', tokenInfoBuilder().with('chainId', chainId).build())
      .with('balanceFiat', balanceFiat)
      .build();
  }

  it('sums tokens and positions exactly, per chain and per type', () => {
    const position = appPositionBuilder()
      .with('tokenInfo', tokenInfoBuilder().with('chainId', '10').build())
      .with('type', 'loan')
      .with('balanceFiat', '-0.2')
      .build();
    const app = appBalanceBuilder()
      .with('groups', [
        appPositionGroupBuilder().with('items', [position]).build(),
      ])
      .build();

    const totals = sumPortfolioRows({
      tokenBalances: [token('1', '0.1'), token('10', '0.2')],
      positionBalances: [app],
    });

    expect(totals).toEqual({
      total: '0.1',
      byChain: { '1': '0.1', '10': '0' },
      byType: { wallet: '0.3', loan: '-0.2' },
    });
  });
});
