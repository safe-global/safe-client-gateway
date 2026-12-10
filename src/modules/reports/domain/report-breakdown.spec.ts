// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import {
  fetchedMonthEndSafeBuilder,
  monthEndHoldingBuilder,
  unavailableMonthEndSafeBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  type FetchedMonthEndSafe,
  MonthEndBalanceState,
  type MonthEndHolding,
  type MonthEndSafe,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  subtractDecimalStrings,
  sumDecimalStrings,
} from '#/modules/portfolio/domain/portfolio-totals';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';
import { reportSnapshotBuilder } from '#/modules/reports/domain/entities/__tests__/report-snapshot.builder';
import { ReportSafeStatus } from '#/modules/reports/domain/entities/report.entity';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';
import {
  buildReportBreakdown,
  getTotalChange,
  isComparable,
} from '#/modules/reports/domain/report-breakdown';

const [chainId, otherChainId] = faker.helpers.uniqueArray(
  () => faker.string.numeric({ length: { min: 1, max: 6 } }),
  2,
);
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const [fiatCode, otherFiatCode] = faker.helpers.uniqueArray(
  () => faker.finance.currencyCode(),
  2,
);

/** A positive decimal string in its shortest form, as the sums return it. */
function decimal(): string {
  return faker.number
    .float({ min: 0.01, max: 1_000_000, fractionDigits: 2 })
    .toString();
}

function holding(overrides: Partial<MonthEndHolding>): MonthEndHolding {
  return { ...monthEndHoldingBuilder().build(), ...overrides };
}

function safeWith(
  safe: Pick<FetchedMonthEndSafe, 'chainId' | 'address'>,
  holdings: Array<MonthEndHolding>,
): FetchedMonthEndSafe {
  return {
    ...fetchedMonthEndSafeBuilder().build(),
    ...safe,
    holdings,
    total: sumDecimalStrings(holdings.map(({ value }) => value ?? undefined)),
  };
}

function safeWorth(
  safe: Pick<FetchedMonthEndSafe, 'chainId' | 'address'>,
  total: string,
): FetchedMonthEndSafe {
  return { ...fetchedMonthEndSafeBuilder().build(), ...safe, total };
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
    const fungibleId = faker.finance.ethereumAddress().toLowerCase();
    const [previousQuantity, previousValue, quantity, value] = [
      decimal(),
      decimal(),
      decimal(),
      decimal(),
    ];
    const previous = snapshot({
      safes: [
        safeWith(safe, [
          holding({
            chainId,
            fungibleId,
            quantity: previousQuantity,
            value: previousValue,
          }),
        ]),
      ],
    });
    const current = snapshot({
      safes: [
        safeWith(safe, [holding({ chainId, fungibleId, quantity, value })]),
      ],
    });
    const change = subtractDecimalStrings(value, previousValue);

    const breakdown = buildReportBreakdown({ current, previous });

    expect(breakdown.comparable).toBe(true);
    expect(breakdown.bySafe).toMatchObject([{ ...safe, total: value, change }]);
    expect(breakdown.byNetwork).toEqual([{ chainId, total: value, change }]);
    expect(breakdown.byAsset).toMatchObject([
      {
        assetId: fungibleId,
        quantity,
        value,
        quantityChange: subtractDecimalStrings(quantity, previousQuantity),
        valueChange: change,
      },
    ]);
  });

  it('starts a holding new in the period from 0', () => {
    const fungibleId = faker.finance.ethereumAddress().toLowerCase();
    const [quantity, value] = [decimal(), decimal()];
    const current = snapshot({
      safes: [
        safeWith(safe, [holding({ chainId, fungibleId, quantity, value })]),
      ],
    });

    const breakdown = buildReportBreakdown({
      current,
      previous: snapshot({ safes: [safeWith(safe, [])] }),
    });

    expect(breakdown.byAsset).toMatchObject([
      { quantityChange: quantity, valueChange: value },
    ]);
  });

  it('lists a holding gone by the period at 0', () => {
    const fungibleId = faker.finance.ethereumAddress().toLowerCase();
    const [quantity, value] = [decimal(), decimal()];
    const previous = snapshot({
      safes: [
        safeWith(safe, [holding({ chainId, fungibleId, quantity, value })]),
      ],
    });

    const breakdown = buildReportBreakdown({
      current: snapshot({ safes: [safeWith(safe, [])] }),
      previous,
    });

    expect(breakdown.byAsset).toMatchObject([
      {
        quantity: '0',
        value: '0',
        quantityChange: subtractDecimalStrings('0', quantity),
        valueChange: subtractDecimalStrings('0', value),
      },
    ]);
    expect(breakdown.byNetwork).toEqual([
      { chainId, total: '0', change: subtractDecimalStrings('0', value) },
    ]);
  });

  it('matches a holding by type and protocol, not by symbol', () => {
    const fungibleId = faker.finance.ethereumAddress().toLowerCase();
    const protocol = faker.company.name();
    const wallet = holding({
      chainId,
      fungibleId,
      type: PositionType.wallet,
      protocol: null,
      value: '1',
    });
    const deposit = holding({
      chainId,
      fungibleId,
      type: PositionType.deposit,
      protocol,
      value: '2',
    });

    const breakdown = buildReportBreakdown({
      current: snapshot({ safes: [safeWith(safe, [wallet, deposit])] }),
      previous: null,
    });

    expect(
      breakdown.byAsset.map(({ type, protocol }) => [type, protocol]),
    ).toEqual([
      [PositionType.wallet, null],
      [PositionType.deposit, protocol],
    ]);
  });

  it('groups a token with one fungible ID on several networks as one asset', () => {
    const onOtherChain = { chainId: otherChainId, address: safe.address };
    const breakdown = buildReportBreakdown({
      current: snapshot({
        safes: [
          safeWith(safe, [
            holding({
              chainId,
              tokenAddress: getAddress(USDC),
              fungibleId: USDC,
              type: PositionType.wallet,
              protocol: null,
              quantity: '1',
              value: '1',
            }),
          ]),
          safeWith(onOtherChain, [
            holding({
              chainId: otherChainId,
              tokenAddress: getAddress(faker.finance.ethereumAddress()),
              fungibleId: USDC,
              type: PositionType.wallet,
              protocol: null,
              quantity: '2',
              value: '2',
            }),
          ]),
        ],
      }),
      previous: null,
    });

    expect(breakdown.byAsset).toMatchObject([
      {
        assetId: USDC,
        chainIds: [chainId, otherChainId],
        quantity: '3',
        value: '3',
      },
    ]);
    expect(breakdown.byNetwork.map(({ chainId: id }) => id)).toEqual([
      chainId,
      otherChainId,
    ]);
  });

  it('keeps tokens of one symbol with different fungible IDs apart', () => {
    const spamUsdc = faker.finance.ethereumAddress().toLowerCase();
    const breakdown = buildReportBreakdown({
      current: snapshot({
        safes: [
          safeWith(safe, [
            holding({
              chainId,
              fungibleId: USDC,
              symbol: 'USDC',
              type: PositionType.wallet,
              protocol: null,
              value: '1',
            }),
            holding({
              chainId,
              fungibleId: spamUsdc,
              symbol: 'USDC',
              type: PositionType.wallet,
              protocol: null,
              value: '0',
            }),
          ]),
        ],
      }),
      previous: null,
    });

    expect(breakdown.byAsset.map(({ assetId }) => assetId)).toEqual([
      USDC,
      spamUsdc,
    ]);
  });

  it('keeps a token without a fungible ID on its own network', () => {
    const tokenAddress = getAddress(faker.finance.ethereumAddress());
    const onOtherChain = { chainId: otherChainId, address: safe.address };
    const breakdown = buildReportBreakdown({
      current: snapshot({
        safes: [
          safeWith(safe, [
            holding({
              chainId,
              tokenAddress,
              fungibleId: null,
              type: PositionType.wallet,
              protocol: null,
            }),
            holding({
              chainId,
              tokenAddress: null,
              fungibleId: null,
              type: PositionType.wallet,
              protocol: null,
            }),
          ]),
          safeWith(onOtherChain, [
            holding({
              chainId: otherChainId,
              tokenAddress,
              fungibleId: null,
              type: PositionType.wallet,
              protocol: null,
            }),
          ]),
        ],
      }),
      previous: null,
    });

    expect(breakdown.byAsset.map(({ assetId }) => assetId)).toEqual([
      `${chainId}:${tokenAddress.toLowerCase()}`,
      `${chainId}:native`,
      `${otherChainId}:${tokenAddress.toLowerCase()}`,
    ]);
  });

  it('sets no change when the periods are not comparable', () => {
    const notFetched: MonthEndSafe = {
      ...unavailableMonthEndSafeBuilder().build(),
      ...safe,
    };
    const breakdown = buildReportBreakdown({
      current: snapshot({
        state: MonthEndBalanceState.Incomplete,
        safes: [notFetched],
      }),
      previous: snapshot({
        safes: [safeWith(safe, [holding({ chainId, value: '1' })])],
      }),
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
    });

    expect(breakdown.byAsset[0].value).toBeNull();
  });

  it('lists a Safe that left the Workspace at 0, so the changes add up', () => {
    const [first, second] = [
      { chainId, address: getAddress(faker.finance.ethereumAddress()) },
      { chainId, address: getAddress(faker.finance.ethereumAddress()) },
    ];
    const [firstBefore, secondBefore, firstAfter] = [
      decimal(),
      decimal(),
      decimal(),
    ];
    const previous = snapshot({
      total: sumDecimalStrings([firstBefore, secondBefore]),
      safes: [safeWorth(first, firstBefore), safeWorth(second, secondBefore)],
    });
    const current = snapshot({
      total: firstAfter,
      safes: [safeWorth(first, firstAfter)],
    });

    const breakdown = buildReportBreakdown({ current, previous });

    expect(breakdown.bySafe).toMatchObject([
      {
        ...first,
        status: MonthEndSafeStatus.Fetched,
        total: firstAfter,
        change: subtractDecimalStrings(firstAfter, firstBefore),
      },
      {
        ...second,
        status: ReportSafeStatus.Removed,
        source: null,
        fetchedAt: null,
        total: '0',
        change: subtractDecimalStrings('0', secondBefore),
      },
    ]);
    expect(
      sumDecimalStrings(breakdown.bySafe.map(({ change }) => change ?? '0')),
    ).toBe(getTotalChange(current, previous));
  });

  it('lists no removed Safe when the periods are not comparable', () => {
    const removed = {
      chainId,
      address: getAddress(faker.finance.ethereumAddress()),
    };

    const breakdown = buildReportBreakdown({
      current: snapshot({ state: MonthEndBalanceState.Incomplete }),
      previous: snapshot({ safes: [safeWorth(removed, '50')] }),
    });

    expect(breakdown.bySafe).toEqual([]);
  });
});
