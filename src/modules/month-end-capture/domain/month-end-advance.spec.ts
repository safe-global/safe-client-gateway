// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  monthEndBalanceBuilder,
  monthEndSafeIdentityBuilder,
  readMonthEndSafeBuilder,
  unavailableMonthEndSafeBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  MonthEndBalanceState,
  MonthEndReadError,
  type MonthEndSafe,
  type MonthEndSafeIdentity,
  MonthEndSafeStatus,
  type ReadMonthEndSafe,
  type UnavailableMonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  advanceMonthEnd,
  getOpenSafes,
} from '#/modules/month-end-capture/domain/month-end-advance';

function pending(identity: MonthEndSafeIdentity): MonthEndSafe {
  return { ...identity, status: MonthEndSafeStatus.Pending };
}

function read(identity: MonthEndSafeIdentity, total: string): ReadMonthEndSafe {
  return { ...readMonthEndSafeBuilder().build(), ...identity, total };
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

  it('completes the row when every Safe is read, with the exact sum', () => {
    const current = monthEndBalanceBuilder()
      .with('payload', { safes: [pending(first), pending(second)] })
      .build();

    const results = [read(first, '0.1'), read(second, '0.2')];

    const update = advanceMonthEnd({
      current,
      results,
      closesRows: false,
      now,
    });

    expect(update).toStrictEqual({
      state: MonthEndBalanceState.Complete,
      total: '0.3',
      closedAt: now,
      payload: { safes: results },
    });
  });

  it('keeps the row open while a Safe is unavailable before the close', () => {
    const failed = unavailable(second);
    const current = monthEndBalanceBuilder()
      .with('payload', { safes: [pending(first), pending(second)] })
      .build();

    const update = advanceMonthEnd({
      current,
      results: [read(first, '1'), failed],
      closesRows: false,
      now,
    });

    expect(update.state).toBe(MonthEndBalanceState.InProgress);
    expect(update.total).toBeNull();
    expect(update.closedAt).toBeNull();
    expect(update.payload.safes[1]).toStrictEqual(failed);
  });

  it('completes a row on a retry that reads the last open Safe', () => {
    const earlier = read(first, '5');
    const current = monthEndBalanceBuilder()
      .with('payload', { safes: [earlier, unavailable(second)] })
      .build();

    const update = advanceMonthEnd({
      current,
      results: [read(second, '2.5')],
      closesRows: false,
      now,
    });

    expect(update.state).toBe(MonthEndBalanceState.Complete);
    expect(update.total).toBe('7.5');
    expect(update.payload.safes[0]).toStrictEqual(earlier);
  });

  it('never replaces a read Safe with a later result', () => {
    const earlier = read(first, '5');
    const current = monthEndBalanceBuilder()
      .with('payload', { safes: [earlier] })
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

  it('closes the row as incomplete with the sum of the read Safes', () => {
    const failed = unavailable(second);
    const current = monthEndBalanceBuilder()
      .with('payload', { safes: [pending(first), pending(second)] })
      .build();

    const update = advanceMonthEnd({
      current,
      results: [read(first, '-1.25'), failed],
      closesRows: true,
      now,
    });

    expect(update.state).toBe(MonthEndBalanceState.Incomplete);
    expect(update.total).toBe('-1.25');
    expect(update.closedAt).toBe(now);
    expect(update.payload.safes[1]).toStrictEqual(failed);
  });

  it('marks a Safe that no run tried as unavailable at the close', () => {
    const current = monthEndBalanceBuilder()
      .with('payload', { safes: [pending(first)] })
      .build();

    const update = advanceMonthEnd({
      current,
      results: [],
      closesRows: true,
      now,
    });

    expect(update).toStrictEqual({
      state: MonthEndBalanceState.Incomplete,
      total: '0',
      closedAt: now,
      payload: {
        safes: [
          {
            ...first,
            status: MonthEndSafeStatus.Unavailable,
            error: MonthEndReadError.NotAttempted,
            attemptedAt: now.toISOString(),
          },
        ],
      },
    });
  });

  it('completes a row without Safes with a total of 0', () => {
    const current = monthEndBalanceBuilder()
      .with('safeCount', 0)
      .with('payload', { safes: [] })
      .build();

    const update = advanceMonthEnd({
      current,
      results: [],
      closesRows: false,
      now,
    });

    expect(update.state).toBe(MonthEndBalanceState.Complete);
    expect(update.total).toBe('0');
  });

  it('ignores a result for a Safe that is not in the row', () => {
    const current = monthEndBalanceBuilder()
      .with('payload', { safes: [pending(first)] })
      .build();

    const update = advanceMonthEnd({
      current,
      results: [read(second, '9')],
      closesRows: false,
      now,
    });

    expect(update.payload.safes).toStrictEqual([pending(first)]);
  });
});

describe('getOpenSafes', () => {
  it('returns the pending and the unavailable Safes', () => {
    const [done, waiting, failed] = [
      readMonthEndSafeBuilder().build(),
      pending(monthEndSafeIdentityBuilder().build()),
      unavailableMonthEndSafeBuilder().build(),
    ];
    const row = monthEndBalanceBuilder()
      .with('payload', { safes: [done, waiting, failed] })
      .build();

    expect(getOpenSafes(row)).toStrictEqual([waiting, failed]);
  });
});
