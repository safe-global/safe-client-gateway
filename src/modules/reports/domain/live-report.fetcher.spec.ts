// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import {
  fetchedMonthEndSafeBuilder,
  monthEndSafeIdentityBuilder,
  unavailableMonthEndSafeBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  MonthEndBalanceState,
  type MonthEndSafeIdentity,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import type { MonthEndFetchSession } from '#/modules/month-end-balances/domain/fetching/month-end-fetch-session';
import type { MonthEndSafeFetcher } from '#/modules/month-end-balances/domain/fetching/month-end-safe-fetcher';
import type { MonthEndWorkspaceSafes } from '#/modules/month-end-balances/domain/fetching/month-end-workspace-safes';
import { sumDecimalStrings } from '#/modules/portfolio/domain/portfolio-totals';
import { NOW_PERIOD } from '#/modules/reports/domain/entities/report-period.entity';
import { LiveReportFetcher } from '#/modules/reports/domain/live-report.fetcher';
import { isComparable } from '#/modules/reports/domain/report-breakdown';

const workspaceSafes = {
  find: vi.fn(),
} as MockedObject<MonthEndWorkspaceSafes>;
const safeFetcher = {
  startLiveSession: vi.fn(),
} as MockedObject<MonthEndSafeFetcher>;
const session = {
  fetch: vi.fn(),
} as MockedObject<MonthEndFetchSession>;

describe('LiveReportFetcher', () => {
  const spaceId = faker.number.int({ min: 1 });
  const fiatCode = faker.finance.currencyCode();
  const maxConcurrentRequests = faker.number.int({ min: 1, max: 5 });
  let fetcher: LiveReportFetcher;

  function fetchedSafe(safe: MonthEndSafeIdentity, total: string) {
    return { ...fetchedMonthEndSafeBuilder().build(), ...safe, total };
  }

  beforeEach(() => {
    vi.resetAllMocks();
    const config = new FakeConfigurationService();
    config.set('reports.live.maxConcurrentRequests', maxConcurrentRequests);
    fetcher = new LiveReportFetcher(workspaceSafes, safeFetcher, config);
    safeFetcher.startLiveSession.mockResolvedValue(session);
  });

  it('fetches every Safe in a live session in the Workspace currency', async () => {
    const safes = [
      monthEndSafeIdentityBuilder().build(),
      monthEndSafeIdentityBuilder().build(),
    ];
    const totals = [faker.finance.amount(), faker.finance.amount()];
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes });
    session.fetch
      .mockResolvedValueOnce(fetchedSafe(safes[0], totals[0]))
      .mockResolvedValueOnce(fetchedSafe(safes[1], totals[1]));

    const snapshot = await fetcher.fetch(spaceId);

    expect(workspaceSafes.find).toHaveBeenCalledWith(spaceId);
    expect(safeFetcher.startLiveSession).toHaveBeenCalledExactlyOnceWith({
      maxConcurrentRequests,
    });
    for (const safe of safes) {
      expect(session.fetch).toHaveBeenCalledWith({ safe, fiatCode });
    }
    expect(snapshot).toMatchObject({
      period: NOW_PERIOD,
      periodEnd: null,
      state: MonthEndBalanceState.Complete,
      fiatCode,
      total: sumDecimalStrings(totals),
      safeCount: 2,
    });
  });

  it('is incomplete when a Safe is unavailable, its total the fetched Safes', async () => {
    const safes = [
      monthEndSafeIdentityBuilder().build(),
      monthEndSafeIdentityBuilder().build(),
    ];
    const total = faker.finance.amount();
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes });
    session.fetch
      .mockResolvedValueOnce(fetchedSafe(safes[0], total))
      .mockResolvedValueOnce({
        ...unavailableMonthEndSafeBuilder().build(),
        ...safes[1],
      });

    const snapshot = await fetcher.fetch(spaceId);

    expect(snapshot).toMatchObject({
      state: MonthEndBalanceState.Incomplete,
      total: sumDecimalStrings([total]),
      safeCount: 2,
    });
    expect(snapshot.safes.map(({ status }) => status)).toEqual([
      MonthEndSafeStatus.Fetched,
      MonthEndSafeStatus.Unavailable,
    ]);
  });

  it('is complete at 0 for a Workspace without Safes', async () => {
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes: [] });

    const snapshot = await fetcher.fetch(spaceId);

    expect(snapshot).toMatchObject({
      state: MonthEndBalanceState.Complete,
      total: '0',
      safeCount: 0,
      safes: [],
    });
    expect(session.fetch).not.toHaveBeenCalled();
  });

  it('is incomplete, so not comparable, when fetched without the Zerion chains', async () => {
    const safe = monthEndSafeIdentityBuilder().build();
    const total = faker.finance.amount();
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes: [safe] });
    const withoutZerionChains = {
      fetch: vi.fn().mockResolvedValue(fetchedSafe(safe, total)),
      isMissingZerionChains: true,
    } as MockedObject<MonthEndFetchSession>;
    safeFetcher.startLiveSession.mockResolvedValue(withoutZerionChains);

    const snapshot = await fetcher.fetch(spaceId);

    expect(snapshot).toMatchObject({
      state: MonthEndBalanceState.Incomplete,
      total: sumDecimalStrings([total]),
    });
    expect(
      isComparable(snapshot, {
        state: MonthEndBalanceState.Complete,
        fiatCode,
      }),
    ).toBe(false);
  });
});
