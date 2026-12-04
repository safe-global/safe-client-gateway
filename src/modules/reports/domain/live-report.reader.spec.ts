// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import {
  monthEndSafeIdentityBuilder,
  readMonthEndSafeBuilder,
  unavailableMonthEndSafeBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  MonthEndBalanceState,
  type MonthEndSafeIdentity,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import type { MonthEndReadSession } from '#/modules/month-end-reading/domain/month-end-read-session';
import type { MonthEndSafeReader } from '#/modules/month-end-reading/domain/month-end-safe-reader';
import type { MonthEndWorkspaceSafes } from '#/modules/month-end-reading/domain/month-end-workspace-safes';
import { NOW_PERIOD } from '#/modules/reports/domain/entities/report-period.entity';
import { LiveReportReader } from '#/modules/reports/domain/live-report.reader';
import { isComparable } from '#/modules/reports/domain/report-breakdown';

const workspaceSafes = {
  find: vi.fn(),
} as MockedObject<MonthEndWorkspaceSafes>;
const safeReader = {
  startLiveSession: vi.fn(),
} as MockedObject<MonthEndSafeReader>;
const session = {
  read: vi.fn(),
} as MockedObject<MonthEndReadSession>;

describe('LiveReportReader', () => {
  const spaceId = faker.number.int({ min: 1 });
  const fiatCode = faker.finance.currencyCode();
  const cacheTtlSeconds = faker.number.int({ min: 10, max: 60 });
  const maxConcurrentRequests = faker.number.int({ min: 1, max: 5 });
  let reader: LiveReportReader;

  function readOk(safe: MonthEndSafeIdentity, total: string) {
    return { ...readMonthEndSafeBuilder().build(), ...safe, total };
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    const config = new FakeConfigurationService();
    config.set('reports.live.cacheTtlSeconds', cacheTtlSeconds);
    config.set('reports.live.maxConcurrentRequests', maxConcurrentRequests);
    reader = new LiveReportReader(workspaceSafes, safeReader, config);
    safeReader.startLiveSession.mockResolvedValue(session);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads every Safe in a live session in the Workspace currency', async () => {
    const safes = [
      monthEndSafeIdentityBuilder().build(),
      monthEndSafeIdentityBuilder().build(),
    ];
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes });
    session.read
      .mockResolvedValueOnce(readOk(safes[0], '1.25'))
      .mockResolvedValueOnce(readOk(safes[1], '2.5'));

    const snapshot = await reader.read(spaceId);

    expect(workspaceSafes.find).toHaveBeenCalledWith(spaceId);
    expect(safeReader.startLiveSession).toHaveBeenCalledExactlyOnceWith({
      maxConcurrentRequests,
    });
    for (const safe of safes) {
      expect(session.read).toHaveBeenCalledWith({ safe, fiatCode });
    }
    expect(snapshot).toMatchObject({
      period: NOW_PERIOD,
      periodEnd: null,
      state: MonthEndBalanceState.Complete,
      fiatCode,
      total: '3.75',
      safeCount: 2,
    });
  });

  it('is incomplete when a Safe is unavailable, its total the read Safes', async () => {
    const safes = [
      monthEndSafeIdentityBuilder().build(),
      monthEndSafeIdentityBuilder().build(),
    ];
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes });
    session.read
      .mockResolvedValueOnce(readOk(safes[0], '7'))
      .mockResolvedValueOnce({
        ...unavailableMonthEndSafeBuilder().build(),
        ...safes[1],
      });

    const snapshot = await reader.read(spaceId);

    expect(snapshot).toMatchObject({
      state: MonthEndBalanceState.Incomplete,
      total: '7',
      safeCount: 2,
    });
    expect(snapshot.safes.map(({ status }) => status)).toEqual([
      MonthEndSafeStatus.Read,
      MonthEndSafeStatus.Unavailable,
    ]);
  });

  it('is complete at 0 for a Workspace without Safes', async () => {
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes: [] });

    const snapshot = await reader.read(spaceId);

    expect(snapshot).toMatchObject({
      state: MonthEndBalanceState.Complete,
      total: '0',
      safeCount: 0,
      safes: [],
    });
    expect(session.read).not.toHaveBeenCalled();
  });

  it('serves the same Workspace and currency from one read until the TTL ends', async () => {
    const safe = monthEndSafeIdentityBuilder().build();
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes: [safe] });
    session.read.mockResolvedValue(readOk(safe, '1'));

    const [first, second] = await Promise.all([
      reader.read(spaceId),
      reader.read(spaceId),
    ]);
    vi.advanceTimersByTime(cacheTtlSeconds * 1_000 - 1);
    const cached = await reader.read(spaceId);
    vi.advanceTimersByTime(1);
    await reader.read(spaceId);

    expect(second).toBe(first);
    expect(cached).toBe(first);
    expect(safeReader.startLiveSession).toHaveBeenCalledTimes(2);
  });

  it('reads again when the Workspace currency changes', async () => {
    const otherFiatCode = faker.helpers.arrayElement(
      ['EUR', 'GBP', 'CHF'].filter((code) => code !== fiatCode),
    );
    workspaceSafes.find
      .mockResolvedValueOnce({ fiatCode, safes: [] })
      .mockResolvedValueOnce({ fiatCode: otherFiatCode, safes: [] });

    const first = await reader.read(spaceId);
    const second = await reader.read(spaceId);

    expect(first.fiatCode).toBe(fiatCode);
    expect(second.fiatCode).toBe(otherFiatCode);
    expect(safeReader.startLiveSession).toHaveBeenCalledTimes(2);
  });

  it('does not keep a read that fails', async () => {
    const error = new Error('No session');
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes: [] });
    safeReader.startLiveSession
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(session);

    await expect(reader.read(spaceId)).rejects.toThrow(error);

    await expect(reader.read(spaceId)).resolves.toMatchObject({ fiatCode });
  });

  it('keeps a newer read when an older one fails after its TTL', async () => {
    const error = new Error('No session');
    let failFirst: (reason: Error) => void = () => {};
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes: [] });
    safeReader.startLiveSession
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          failFirst = reject;
        }),
      )
      .mockResolvedValue(session);

    const first = reader.read(spaceId);
    await vi.advanceTimersByTimeAsync(cacheTtlSeconds * 1_000);
    const second = await reader.read(spaceId);
    failFirst(error);
    await expect(first).rejects.toThrow(error);
    const third = await reader.read(spaceId);

    expect(third).toBe(second);
    expect(safeReader.startLiveSession).toHaveBeenCalledTimes(2);
  });

  it('is incomplete, so not comparable, when read without the Zerion chains', async () => {
    const safe = monthEndSafeIdentityBuilder().build();
    workspaceSafes.find.mockResolvedValue({ fiatCode, safes: [safe] });
    const withoutZerionChains = {
      read: vi.fn().mockResolvedValue(readOk(safe, '5')),
      isMissingZerionChains: true,
    } as MockedObject<MonthEndReadSession>;
    safeReader.startLiveSession.mockResolvedValue(withoutZerionChains);

    const snapshot = await reader.read(spaceId);

    expect(snapshot).toMatchObject({
      state: MonthEndBalanceState.Incomplete,
      total: '5',
    });
    expect(
      isComparable(snapshot, {
        state: MonthEndBalanceState.Complete,
        fiatCode,
      }),
    ).toBe(false);
  });
});
