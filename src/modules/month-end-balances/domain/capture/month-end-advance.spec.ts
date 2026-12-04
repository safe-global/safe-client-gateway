// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  advanceMonthEnd,
  getOpenSafes,
} from '#/modules/month-end-balances/domain/capture/month-end-advance';
import {
  fetchedMonthEndSafeBuilder,
  monthEndBalanceBuilder,
  monthEndSafeIdentityBuilder,
  unavailableMonthEndSafeBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  type FetchedMonthEndSafe,
  MonthEndBalanceState,
  type MonthEndBalancesPayload,
  MonthEndFetchError,
  type MonthEndSafe,
  type MonthEndSafeIdentity,
  MonthEndSafeStatus,
  type UnavailableMonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';

function pending(identity: MonthEndSafeIdentity): MonthEndSafe {
  return { ...identity, status: MonthEndSafeStatus.Pending };
}

function fetched(
  identity: MonthEndSafeIdentity,
  total: string,
): FetchedMonthEndSafe {
  return { ...fetchedMonthEndSafeBuilder().build(), ...identity, total };
}

function openPayload(safes: Array<MonthEndSafe>): MonthEndBalancesPayload {
  return { total: null, safeCount: safes.length, safes };
}

function unavailable(identity: MonthEndSafeIdentity): UnavailableMonthEndSafe {
  return { ...unavailableMonthEndSafeBuilder().build(), ...identity };
}

describe('advanceMonthEnd', () => {
  const now = faker.date.recent();
  const [first, second] = [
    monthEndSafeIdentityBuilder().build(),
    monthEndSafeIdentityBuilder().build(),
  ];

  it('completes the row when every Safe is fetched, with the exact sum', () => {
    const current = monthEndBalanceBuilder()
      .with('payload', openPayload([pending(first), pending(second)]))
      .build();

    const results = [fetched(first, '0.1'), fetched(second, '0.2')];

    const update = advanceMonthEnd({
      current,
      results,
      closesRows: false,
      now,
    });

    expect(update).toStrictEqual({
      state: MonthEndBalanceState.Complete,
      closedAt: now,
      payload: { total: '0.3', safeCount: 2, safes: results },
    });
  });

  it('keeps the row open while a Safe is unavailable before the close', () => {
    const failed = unavailable(second);
    const current = monthEndBalanceBuilder()
      .with('payload', openPayload([pending(first), pending(second)]))
      .build();

    const update = advanceMonthEnd({
      current,
      results: [fetched(first, '1'), failed],
      closesRows: false,
      now,
    });

    expect(update.state).toBe(MonthEndBalanceState.InProgress);
    expect(update.payload.total).toBeNull();
    expect(update.closedAt).toBeNull();
    expect(update.payload.safes[1]).toStrictEqual(failed);
  });

  it('completes a row on a retry that fetches the last open Safe', () => {
    const earlier = fetched(first, '5');
    const current = monthEndBalanceBuilder()
      .with('payload', openPayload([earlier, unavailable(second)]))
      .build();

    const update = advanceMonthEnd({
      current,
      results: [fetched(second, '2.5')],
      closesRows: false,
      now,
    });

    expect(update.state).toBe(MonthEndBalanceState.Complete);
    expect(update.payload.total).toBe('7.5');
    expect(update.payload.safes[0]).toStrictEqual(earlier);
  });

  it('never replaces a fetched Safe with a later result', () => {
    const earlier = fetched(first, '5');
    const current = monthEndBalanceBuilder()
      .with('payload', openPayload([earlier]))
      .build();

    const update = advanceMonthEnd({
      current,
      results: [unavailable(first)],
      closesRows: false,
      now,
    });

    expect(update.payload.safes).toStrictEqual([earlier]);
    expect(update.state).toBe(MonthEndBalanceState.Complete);
  });

  it('closes the row as incomplete with the sum of the fetched Safes', () => {
    const failed = unavailable(second);
    const current = monthEndBalanceBuilder()
      .with('payload', openPayload([pending(first), pending(second)]))
      .build();

    const update = advanceMonthEnd({
      current,
      results: [fetched(first, '-1.25'), failed],
      closesRows: true,
      now,
    });

    expect(update.state).toBe(MonthEndBalanceState.Incomplete);
    expect(update.payload.total).toBe('-1.25');
    expect(update.closedAt).toBe(now);
    expect(update.payload.safes[1]).toStrictEqual(failed);
  });

  it('marks a Safe that no run tried as unavailable at the close', () => {
    const current = monthEndBalanceBuilder()
      .with('payload', openPayload([pending(first)]))
      .build();

    const update = advanceMonthEnd({
      current,
      results: [],
      closesRows: true,
      now,
    });

    expect(update).toStrictEqual({
      state: MonthEndBalanceState.Incomplete,
      closedAt: now,
      payload: {
        total: '0',
        safeCount: 1,
        safes: [
          {
            ...first,
            status: MonthEndSafeStatus.Unavailable,
            error: MonthEndFetchError.NotAttempted,
            attemptedAt: now.toISOString(),
          },
        ],
      },
    });
  });

  it('completes a row without Safes with a total of 0', () => {
    const current = monthEndBalanceBuilder()
      .with('payload', openPayload([]))
      .build();

    const update = advanceMonthEnd({
      current,
      results: [],
      closesRows: false,
      now,
    });

    expect(update.state).toBe(MonthEndBalanceState.Complete);
    expect(update.payload.total).toBe('0');
  });

  it('ignores a result for a Safe that is not in the row', () => {
    const current = monthEndBalanceBuilder()
      .with('payload', openPayload([pending(first)]))
      .build();

    const update = advanceMonthEnd({
      current,
      results: [fetched(second, '9')],
      closesRows: false,
      now,
    });

    expect(update.payload.safes).toStrictEqual([pending(first)]);
  });
});

describe('getOpenSafes', () => {
  it('returns the pending and the unavailable Safes', () => {
    const [done, waiting, failed] = [
      fetchedMonthEndSafeBuilder().build(),
      pending(monthEndSafeIdentityBuilder().build()),
      unavailableMonthEndSafeBuilder().build(),
    ];
    const row = monthEndBalanceBuilder()
      .with('payload', openPayload([done, waiting, failed]))
      .build();

    expect(getOpenSafes(row)).toStrictEqual([waiting, failed]);
  });
});
