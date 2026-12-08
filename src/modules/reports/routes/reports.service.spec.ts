// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { NoActiveSubscriptionError } from '#/modules/entitlements/domain/errors/no-active-subscription.error';
import type { ISubscriptionsRepository } from '#/modules/entitlements/domain/subscriptions.repository.interface';
import {
  fetchedMonthEndSafeBuilder,
  monthEndBalanceBuilder,
  monthEndHoldingBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  type FetchedMonthEndSafe,
  type MonthEndBalance,
  MonthEndBalanceState,
  type MonthEndBalanceTotals,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  getPeriodEndBefore,
  getPreviousPeriodEnd,
  toPeriod,
} from '#/modules/month-end-balances/domain/helpers/period-end.helpers';
import type { IMonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository.interface';
import {
  subtractDecimalStrings,
  sumDecimalStrings,
} from '#/modules/portfolio/domain/portfolio-totals';
import { reportSnapshotBuilder } from '#/modules/reports/domain/entities/__tests__/report-snapshot.builder';
import { NOW_PERIOD } from '#/modules/reports/domain/entities/report-period.entity';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';
import type { LiveReportFetcher } from '#/modules/reports/domain/live-report.fetcher';
import { ReportsService } from '#/modules/reports/routes/reports.service';
import { memberBuilder } from '#/modules/users/datasources/entities/__tests__/member.entity.db.builder';
import type { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';

const membersRepository = {
  findOne: vi.fn(),
} as MockedObject<IMembersRepository>;

const subscriptionsRepository = {
  getSubscriptionSummary: vi.fn(),
} as MockedObject<ISubscriptionsRepository>;

const monthEndBalancesRepository = {
  findBySpaceIdAndPeriod: vi.fn(),
  findTotalsBySpaceId: vi.fn(),
  findNewestComplete: vi.fn(),
} as MockedObject<IMonthEndBalancesRepository>;

const liveReportFetcher = {
  fetch: vi.fn(),
} as MockedObject<LiveReportFetcher>;

function completeRow(args: {
  periodEnd: string;
  fiatCode: string;
  safes: Array<FetchedMonthEndSafe>;
}): MonthEndBalance {
  return monthEndBalanceBuilder()
    .with('periodEnd', args.periodEnd)
    .with('state', MonthEndBalanceState.Complete)
    .with('fiatCode', args.fiatCode)
    .with('closedAt', faker.date.recent())
    .with('payload', {
      total: sumDecimalStrings(args.safes.map(({ total }) => total)),
      safeCount: args.safes.length,
      safes: args.safes,
    })
    .build();
}

function totalsOf(row: MonthEndBalance): MonthEndBalanceTotals {
  const { payload, ...columns } = row;
  return { ...columns, total: payload.total, safeCount: payload.safeCount };
}

function safeWorth(total: string): FetchedMonthEndSafe {
  const safe = fetchedMonthEndSafeBuilder().build();
  return {
    ...safe,
    total,
    holdings: [
      {
        ...monthEndHoldingBuilder().build(),
        chainId: safe.chainId,
        value: total,
      },
    ],
  };
}

function liveSnapshot(overrides: Partial<ReportSnapshot>): ReportSnapshot {
  return {
    ...reportSnapshotBuilder()
      .with('period', NOW_PERIOD)
      .with('periodEnd', null)
      .build(),
    ...overrides,
  };
}

describe('ReportsService', () => {
  const spaceId = faker.number.int({ min: 1, max: 100_000 });
  const userId = faker.number.int({ min: 1, max: 100_000 });
  const authPayload = new AuthPayload(
    siweAuthPayloadDtoBuilder().with('sub', userId.toString()).build(),
  );
  const [fiatCode, otherFiatCode] = faker.helpers.uniqueArray(
    () => faker.finance.currencyCode(),
    2,
  );
  const periodEnd = getPeriodEndBefore(faker.date.past());
  const period = toPeriod(periodEnd);
  const previousPeriodEnd = getPreviousPeriodEnd(periodEnd);
  const previousPeriod = toPeriod(previousPeriodEnd);
  let service: ReportsService;

  /** `periodEnd` and the months before it, newest first. */
  function consecutivePeriodEnds(count: number): Array<string> {
    const periodEnds = [periodEnd];
    while (periodEnds.length < count) {
      periodEnds.push(getPreviousPeriodEnd(periodEnds[periodEnds.length - 1]));
    }
    return periodEnds;
  }

  function amount(): string {
    return faker.finance.amount({ min: 1, max: 1_000_000 });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    service = new ReportsService(
      membersRepository,
      subscriptionsRepository,
      monthEndBalancesRepository,
      liveReportFetcher,
    );
    membersRepository.findOne.mockResolvedValue(memberBuilder().build());
    subscriptionsRepository.getSubscriptionSummary.mockResolvedValue({
      hasEverSubscribed: true,
      activePlanId: faker.string.uuid(),
    });
  });

  describe('access', () => {
    it.each([
      [
        'getReports',
        (): Promise<unknown> => service.getReports({ spaceId, authPayload }),
      ],
      [
        'getReport',
        (): Promise<unknown> =>
          service.getReport({ spaceId, authPayload, period: NOW_PERIOD }),
      ],
      [
        'getStatement',
        (): Promise<unknown> =>
          service.getStatement({ spaceId, authPayload, period: NOW_PERIOD }),
      ],
    ])('%s rejects a caller who is not an active member', async (_, call) => {
      membersRepository.findOne.mockResolvedValue(null);

      await expect(call()).rejects.toThrow(
        new HttpExceptionNoLog(
          'User is not a member of this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(membersRepository.findOne).toHaveBeenCalledWith({
        user: { id: userId },
        space: { id: spaceId },
        status: 'ACTIVE',
      });
      expect(liveReportFetcher.fetch).not.toHaveBeenCalled();
    });

    it.each([
      [
        'getReports',
        (): Promise<unknown> => service.getReports({ spaceId, authPayload }),
      ],
      [
        'getReport',
        (): Promise<unknown> =>
          service.getReport({ spaceId, authPayload, period }),
      ],
      [
        'getStatement',
        (): Promise<unknown> =>
          service.getStatement({ spaceId, authPayload, period }),
      ],
    ])(
      '%s rejects a Workspace without an active subscription',
      async (_, call) => {
        subscriptionsRepository.getSubscriptionSummary.mockResolvedValue({
          hasEverSubscribed: true,
          activePlanId: null,
        });

        await expect(call()).rejects.toThrow(new NoActiveSubscriptionError());
        expect(
          subscriptionsRepository.getSubscriptionSummary,
        ).toHaveBeenCalledWith(spaceId);
        expect(liveReportFetcher.fetch).not.toHaveBeenCalled();
        expect(
          monthEndBalancesRepository.findBySpaceIdAndPeriod,
        ).not.toHaveBeenCalled();
      },
    );
  });

  describe('getReports', () => {
    it('lists the month ends and compares now with the newest complete one', async () => {
      const newest = completeRow({
        periodEnd,
        fiatCode,
        safes: [safeWorth(amount())],
      });
      const older = completeRow({
        periodEnd: previousPeriodEnd,
        fiatCode,
        safes: [safeWorth(amount())],
      });
      const nowTotal = amount();
      monthEndBalancesRepository.findTotalsBySpaceId.mockResolvedValue(
        [newest, older].map(totalsOf),
      );
      monthEndBalancesRepository.findNewestComplete.mockResolvedValue(newest);
      liveReportFetcher.fetch.mockResolvedValue(
        liveSnapshot({ fiatCode, total: nowTotal }),
      );

      const reports = await service.getReports({ spaceId, authPayload });

      expect(reports.now).toMatchObject({
        period: NOW_PERIOD,
        total: nowTotal,
        previousPeriod: period,
        change: subtractDecimalStrings(nowTotal, newest.payload.total ?? '0'),
      });
      expect(reports.periods).toMatchObject([
        {
          period,
          previousPeriod,
          change: subtractDecimalStrings(
            newest.payload.total ?? '0',
            older.payload.total ?? '0',
          ),
        },
        { period: previousPeriod, previousPeriod: null, change: null },
      ]);
      expect(
        monthEndBalancesRepository.findTotalsBySpaceId,
      ).toHaveBeenCalledWith({ spaceId, limit: 7 });
      expect(
        monthEndBalancesRepository.findNewestComplete,
      ).toHaveBeenCalledWith(spaceId);
    });

    it('compares now with an older complete month end when the listed ones are incomplete', async () => {
      const periodEnds = consecutivePeriodEnds(8);
      const incomplete = periodEnds.slice(0, 7).map((end) => ({
        ...completeRow({ periodEnd: end, fiatCode, safes: [] }),
        state: MonthEndBalanceState.Incomplete,
      }));
      const baseline = completeRow({
        periodEnd: periodEnds[7],
        fiatCode,
        safes: [safeWorth(amount())],
      });
      const nowTotal = amount();
      monthEndBalancesRepository.findTotalsBySpaceId.mockResolvedValue(
        incomplete.map(totalsOf),
      );
      monthEndBalancesRepository.findNewestComplete.mockResolvedValue(baseline);
      liveReportFetcher.fetch.mockResolvedValue(
        liveSnapshot({ fiatCode, total: nowTotal }),
      );

      const { now } = await service.getReports({ spaceId, authPayload });

      expect(now).toMatchObject({
        previousPeriod: toPeriod(baseline.periodEnd),
        change: subtractDecimalStrings(nowTotal, baseline.payload.total ?? '0'),
      });
    });

    it('lists at most 6 month ends, the oldest compared with the 7th', async () => {
      const periodEnds = consecutivePeriodEnds(7);
      const rows = periodEnds.map((end) =>
        completeRow({ periodEnd: end, fiatCode, safes: [safeWorth(amount())] }),
      );
      monthEndBalancesRepository.findTotalsBySpaceId.mockResolvedValue(
        rows.map(totalsOf),
      );
      liveReportFetcher.fetch.mockResolvedValue(liveSnapshot({ fiatCode }));

      const { periods } = await service.getReports({ spaceId, authPayload });

      expect(periods).toHaveLength(6);
      expect(periods[5]).toMatchObject({
        period: toPeriod(periodEnds[5]),
        change: subtractDecimalStrings(
          rows[5].payload.total ?? '0',
          rows[6].payload.total ?? '0',
        ),
      });
    });

    it('does not compare now with a month end in another currency', async () => {
      const otherCurrencyRow = completeRow({
        periodEnd,
        fiatCode: otherFiatCode,
        safes: [],
      });
      monthEndBalancesRepository.findTotalsBySpaceId.mockResolvedValue([
        totalsOf(otherCurrencyRow),
      ]);
      monthEndBalancesRepository.findNewestComplete.mockResolvedValue(
        otherCurrencyRow,
      );
      liveReportFetcher.fetch.mockResolvedValue(liveSnapshot({ fiatCode }));

      const { now } = await service.getReports({ spaceId, authPayload });

      expect(now).toMatchObject({ previousPeriod: null, change: null });
    });
  });

  describe('getReport', () => {
    it('compares a month end with the month before it', async () => {
      const before = safeWorth(amount());
      const afterTotal = amount();
      const after = {
        ...before,
        total: afterTotal,
        holdings: [{ ...before.holdings[0], value: afterTotal }],
      };
      const rows = new Map([
        [periodEnd, completeRow({ periodEnd, fiatCode, safes: [after] })],
        [
          previousPeriodEnd,
          completeRow({
            periodEnd: previousPeriodEnd,
            fiatCode,
            safes: [before],
          }),
        ],
      ]);
      monthEndBalancesRepository.findBySpaceIdAndPeriod.mockImplementation(
        (args) => Promise.resolve(rows.get(args.periodEnd) ?? null),
      );
      const change = subtractDecimalStrings(afterTotal, before.total);

      const report = await service.getReport({ spaceId, authPayload, period });

      expect(report).toMatchObject({
        period,
        comparable: true,
        previousPeriod,
        change,
        bySafe: [{ address: before.address, change }],
      });
      expect(liveReportFetcher.fetch).not.toHaveBeenCalled();
    });

    it('compares now with the newest complete month end', async () => {
      const safe = safeWorth(amount());
      const nowTotal = amount();
      monthEndBalancesRepository.findNewestComplete.mockResolvedValue(
        completeRow({ periodEnd: previousPeriodEnd, fiatCode, safes: [safe] }),
      );
      liveReportFetcher.fetch.mockResolvedValue(
        liveSnapshot({
          fiatCode,
          total: nowTotal,
          safes: [{ ...safe, total: nowTotal }],
        }),
      );
      const change = subtractDecimalStrings(nowTotal, safe.total);

      const report = await service.getReport({
        spaceId,
        authPayload,
        period: NOW_PERIOD,
      });

      expect(
        monthEndBalancesRepository.findNewestComplete,
      ).toHaveBeenCalledWith(spaceId);
      expect(report).toMatchObject({
        period: NOW_PERIOD,
        previousPeriod,
        change,
        bySafe: [{ change }],
      });
    });

    it('has no changes for the first month end', async () => {
      const row = completeRow({
        periodEnd,
        fiatCode,
        safes: [safeWorth(amount())],
      });
      monthEndBalancesRepository.findBySpaceIdAndPeriod.mockImplementation(
        (args) => Promise.resolve(args.periodEnd === periodEnd ? row : null),
      );

      const report = await service.getReport({ spaceId, authPayload, period });

      expect(report).toMatchObject({
        comparable: false,
        change: null,
        previousPeriod: null,
      });
    });

    it('rejects a month without a row', async () => {
      monthEndBalancesRepository.findBySpaceIdAndPeriod.mockResolvedValue(null);

      await expect(
        service.getReport({ spaceId, authPayload, period }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'No report for this period',
          HttpStatus.NOT_FOUND,
        ),
      );
      expect(
        monthEndBalancesRepository.findBySpaceIdAndPeriod,
      ).toHaveBeenCalledWith({ spaceId, periodEnd });
    });
  });

  describe('getStatement', () => {
    it('returns every holding of a month end, grouped by Safe', async () => {
      const safe = safeWorth(amount());
      monthEndBalancesRepository.findBySpaceIdAndPeriod.mockResolvedValue(
        completeRow({ periodEnd, fiatCode, safes: [safe] }),
      );

      const statement = await service.getStatement({
        spaceId,
        authPayload,
        period,
      });

      expect(statement).toMatchObject({
        period,
        fiatCode,
        safes: [
          {
            address: safe.address,
            status: MonthEndSafeStatus.Fetched,
            total: safe.total,
            holdings: safe.holdings,
          },
        ],
      });
      expect(statement).not.toHaveProperty('change');
    });

    it('fetches now live', async () => {
      liveReportFetcher.fetch.mockResolvedValue(liveSnapshot({ fiatCode }));

      const statement = await service.getStatement({
        spaceId,
        authPayload,
        period: NOW_PERIOD,
      });

      expect(liveReportFetcher.fetch).toHaveBeenCalledWith(spaceId);
      expect(statement).toMatchObject({
        period: NOW_PERIOD,
        periodEnd: null,
        safes: [],
      });
      expect(
        monthEndBalancesRepository.findBySpaceIdAndPeriod,
      ).not.toHaveBeenCalled();
    });

    it('rejects a month without a row', async () => {
      monthEndBalancesRepository.findBySpaceIdAndPeriod.mockResolvedValue(null);

      await expect(
        service.getStatement({ spaceId, authPayload, period }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'No report for this period',
          HttpStatus.NOT_FOUND,
        ),
      );
    });
  });
});
