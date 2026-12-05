// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import {
  monthEndHoldingBuilder,
  readMonthEndSafeBuilder,
  unavailableMonthEndSafeBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  MonthEndBalanceState,
  type MonthEndHolding,
  type MonthEndSafe,
  MonthEndSafeStatus,
  type ReadMonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { sumDecimalStrings } from '#/modules/portfolio/domain/portfolio-totals';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';
import { AssetGroups } from '#/modules/reports/domain/asset-groups';
import { reportSnapshotBuilder } from '#/modules/reports/domain/entities/__tests__/report-snapshot.builder';
import { ReportSafeStatus } from '#/modules/reports/domain/entities/report.entity';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';
import {
  buildReportBreakdown,
  getTotalChange,
  isComparable,
} from '#/modules/reports/domain/report-breakdown';

const [chainId, bridgedChainId] = faker.helpers.uniqueArray(
  () => faker.string.numeric({ length: { min: 1, max: 6 } }),
  2,
);
const bridgedAssetId = faker.finance.currencyCode();
const bridgedOnChain = getAddress(faker.finance.ethereumAddress());
const bridgedOnOtherChain = getAddress(faker.finance.ethereumAddress());
const [fiatCode, otherFiatCode] = faker.helpers.uniqueArray(
  () => faker.finance.currencyCode(),
  2,
);

function createAssetGroups(): AssetGroups {
  const config = new FakeConfigurationService();
  config.set('reports.bridgedAssets', {
    [chainId]: { [bridgedAssetId]: bridgedOnChain },
    [bridgedChainId]: { [bridgedAssetId]: bridgedOnOtherChain },
  });
  return new AssetGroups(config);
}

const assetGroups = createAssetGroups();

function holding(overrides: Partial<MonthEndHolding>): MonthEndHolding {
  return { ...monthEndHoldingBuilder().build(), ...overrides };
}

function safeWith(
  safe: Pick<ReadMonthEndSafe, 'chainId' | 'address'>,
  holdings: Array<MonthEndHolding>,
): ReadMonthEndSafe {
  return {
    ...readMonthEndSafeBuilder().build(),
    ...safe,
    holdings,
    total: sumDecimalStrings(holdings.map(({ value }) => value ?? undefined)),
  };
}

function safeWorth(
  safe: Pick<ReadMonthEndSafe, 'chainId' | 'address'>,
  total: string,
): ReadMonthEndSafe {
  return { ...readMonthEndSafeBuilder().build(), ...safe, total };
}

function snapshot(overrides: Partial<ReportSnapshot>): ReportSnapshot {
  return {
    ...reportSnapshotBuilder().with('fiatCode', fiatCode).build(),
    ...overrides,
  };
}

describe('isComparable', () => {
  const complete = { state: MonthEndBalanceState.Complete, fiatCode };

  it('compares two complete periods in one currency', () => {
    expect(isComparable(complete, complete)).toBe(true);
  });

  it.each([
    ['no period before', complete, null],
    [
      'an incomplete period before',
      complete,
      { ...complete, state: MonthEndBalanceState.Incomplete },
    ],
    [
      'a period before in progress',
      complete,
      { ...complete, state: MonthEndBalanceState.InProgress },
    ],
    [
      'an incomplete period',
      { ...complete, state: MonthEndBalanceState.Incomplete },
      complete,
    ],
    ['another currency', complete, { ...complete, fiatCode: otherFiatCode }],
  ])('does not compare with %s', (_, current, previous) => {
    expect(isComparable(current, previous)).toBe(false);
  });
});

describe('getTotalChange', () => {
  it('subtracts the totals exactly', () => {
    expect(
      getTotalChange(snapshot({ total: '0.3' }), snapshot({ total: '0.1' })),
    ).toBe('0.2');
  });

  it('is null when the periods are not comparable', () => {
    expect(
      getTotalChange(
        snapshot({ total: '5', fiatCode }),
        snapshot({ total: '1', fiatCode: otherFiatCode }),
      ),
    ).toBeNull();
  });
});

describe('buildReportBreakdown', () => {
  const safe = {
    chainId,
    address: getAddress(faker.finance.ethereumAddress()),
  };

  it('shows changes by Safe, network and asset between comparable periods', () => {
    const token = getAddress(faker.finance.ethereumAddress());
    const previous = snapshot({
      safes: [
        safeWith(safe, [
          holding({ chainId, tokenAddress: token, quantity: '1', value: '10' }),
        ]),
      ],
    });
    const current = snapshot({
      safes: [
        safeWith(safe, [
          holding({
            chainId,
            tokenAddress: token,
            quantity: '1.5',
            value: '16',
          }),
        ]),
      ],
    });

    const breakdown = buildReportBreakdown({ current, previous, assetGroups });

    expect(breakdown.comparable).toBe(true);
    expect(breakdown.bySafe).toMatchObject([
      { ...safe, total: '16', change: '6' },
    ]);
    expect(breakdown.byNetwork).toEqual([
      { chainId, total: '16', change: '6' },
    ]);
    expect(breakdown.byAsset).toMatchObject([
      {
        assetId: `${chainId}:${token}`,
        quantity: '1.5',
        value: '16',
        quantityChange: '0.5',
        valueChange: '6',
      },
    ]);
  });

  it('starts a holding new in the period from 0', () => {
    const token = getAddress(faker.finance.ethereumAddress());
    const current = snapshot({
      safes: [
        safeWith(safe, [
          holding({ chainId, tokenAddress: token, quantity: '2', value: '4' }),
        ]),
      ],
    });

    const breakdown = buildReportBreakdown({
      current,
      previous: snapshot({ safes: [safeWith(safe, [])] }),
      assetGroups,
    });

    expect(breakdown.byAsset).toMatchObject([
      { quantityChange: '2', valueChange: '4' },
    ]);
  });

  it('lists a holding gone by the period at 0', () => {
    const token = getAddress(faker.finance.ethereumAddress());
    const previous = snapshot({
      safes: [
        safeWith(safe, [
          holding({ chainId, tokenAddress: token, quantity: '3', value: '9' }),
        ]),
      ],
    });

    const breakdown = buildReportBreakdown({
      current: snapshot({ safes: [safeWith(safe, [])] }),
      previous,
      assetGroups,
    });

    expect(breakdown.byAsset).toMatchObject([
      { quantity: '0', value: '0', quantityChange: '-3', valueChange: '-9' },
    ]);
    expect(breakdown.byNetwork).toEqual([
      { chainId, total: '0', change: '-9' },
    ]);
  });

  it('matches a holding by type and protocol, not by symbol', () => {
    const token = getAddress(faker.finance.ethereumAddress());
    const wallet = holding({
      chainId,
      tokenAddress: token,
      type: PositionType.wallet,
      protocol: null,
      value: '1',
    });
    const deposit = holding({
      chainId,
      tokenAddress: token,
      type: 'deposit',
      protocol: 'Aave',
      value: '2',
    });

    const breakdown = buildReportBreakdown({
      current: snapshot({ safes: [safeWith(safe, [wallet, deposit])] }),
      previous: null,
      assetGroups,
    });

    expect(
      breakdown.byAsset.map(({ type, protocol }) => [type, protocol]),
    ).toEqual([
      [PositionType.wallet, null],
      ['deposit', 'Aave'],
    ]);
  });

  it('groups a token known on several networks as one asset', () => {
    const onOtherChain = { chainId: bridgedChainId, address: safe.address };
    const breakdown = buildReportBreakdown({
      current: snapshot({
        safes: [
          safeWith(safe, [
            holding({
              chainId,
              tokenAddress: bridgedOnChain,
              type: PositionType.wallet,
              protocol: null,
              quantity: '1',
              value: '1',
            }),
          ]),
          safeWith(onOtherChain, [
            holding({
              chainId: bridgedChainId,
              tokenAddress: bridgedOnOtherChain,
              type: PositionType.wallet,
              protocol: null,
              quantity: '2',
              value: '2',
            }),
          ]),
        ],
      }),
      previous: null,
      assetGroups,
    });

    expect(breakdown.byAsset).toMatchObject([
      {
        assetId: bridgedAssetId,
        chainIds: [chainId, bridgedChainId],
        quantity: '3',
        value: '3',
      },
    ]);
    expect(breakdown.byNetwork.map(({ chainId: id }) => id)).toEqual([
      chainId,
      bridgedChainId,
    ]);
  });

  it('sets no change when the periods are not comparable', () => {
    const unread: MonthEndSafe = {
      ...unavailableMonthEndSafeBuilder().build(),
      ...safe,
    };
    const breakdown = buildReportBreakdown({
      current: snapshot({
        state: MonthEndBalanceState.Incomplete,
        safes: [unread],
      }),
      previous: snapshot({
        safes: [safeWith(safe, [holding({ chainId, value: '1' })])],
      }),
      assetGroups,
    });

    expect(breakdown.comparable).toBe(false);
    expect(breakdown.bySafe).toMatchObject([
      { status: MonthEndSafeStatus.Unavailable, total: null, change: null },
    ]);
    expect(breakdown.byNetwork).toEqual([]);
    expect(breakdown.byAsset).toEqual([]);
  });

  it('keeps a value of null when no holding of an asset has a price', () => {
    const breakdown = buildReportBreakdown({
      current: snapshot({
        safes: [
          safeWith(safe, [holding({ chainId, price: null, value: null })]),
        ],
      }),
      previous: null,
      assetGroups,
    });

    expect(breakdown.byAsset[0].value).toBeNull();
  });

  it('lists a Safe that left the Workspace at 0, so the changes add up', () => {
    const [first, second] = [
      { chainId, address: getAddress(faker.finance.ethereumAddress()) },
      { chainId, address: getAddress(faker.finance.ethereumAddress()) },
    ];
    const previous = snapshot({
      total: '150',
      safes: [safeWorth(first, '100'), safeWorth(second, '50')],
    });
    const current = snapshot({
      total: '120',
      safes: [safeWorth(first, '120')],
    });

    const breakdown = buildReportBreakdown({ current, previous, assetGroups });

    expect(breakdown.bySafe).toMatchObject([
      { ...first, status: MonthEndSafeStatus.Read, total: '120', change: '20' },
      {
        ...second,
        status: ReportSafeStatus.Removed,
        source: null,
        fetchedAt: null,
        total: '0',
        change: '-50',
      },
    ]);
    expect(
      sumDecimalStrings(breakdown.bySafe.map(({ change }) => change ?? '0')),
    ).toBe(getTotalChange(current, previous));
    expect(getTotalChange(current, previous)).toBe('-30');
  });

  it('lists no removed Safe when the periods are not comparable', () => {
    const removed = {
      chainId,
      address: getAddress(faker.finance.ethereumAddress()),
    };

    const breakdown = buildReportBreakdown({
      current: snapshot({ state: MonthEndBalanceState.Incomplete }),
      previous: snapshot({ safes: [safeWorth(removed, '50')] }),
      assetGroups,
    });

    expect(breakdown.bySafe).toEqual([]);
  });
});
