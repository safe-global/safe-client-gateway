// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { NoActiveSubscriptionError } from '#/modules/entitlements/domain/errors/no-active-subscription.error';
import type { ISubscriptionsRepository } from '#/modules/entitlements/domain/subscriptions.repository.interface';
import {
  monthEndBalanceBuilder,
  monthEndHoldingBuilder,
  readMonthEndSafeBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  type MonthEndBalance,
  MonthEndBalanceState,
  MonthEndSafeStatus,
  type ReadMonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import type { IMonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository.interface';
import { sumDecimalStrings } from '#/modules/portfolio/domain/portfolio-totals';
import { AssetGroups } from '#/modules/reports/domain/asset-groups';
import { reportSnapshotBuilder } from '#/modules/reports/domain/entities/__tests__/report-snapshot.builder';
import { NOW_PERIOD } from '#/modules/reports/domain/entities/report-period.entity';
import type { ReportSnapshot } from '#/modules/reports/domain/entities/report-snapshot.entity';
import type { LiveReportReader } from '#/modules/reports/domain/live-report.reader';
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
  findSummariesBySpaceId: vi.fn(),
} as MockedObject<IMonthEndBalancesRepository>;

const liveReportReader = {
  read: vi.fn(),
} as MockedObject<LiveReportReader>;

function completeRow(args: {
  periodEnd: string;
  fiatCode: string;
  safes: Array<ReadMonthEndSafe>;
}): MonthEndBalance {
  return monthEndBalanceBuilder()
    .with('periodEnd', args.periodEnd)
    .with('state', MonthEndBalanceState.Complete)
    .with('fiatCode', args.fiatCode)
    .with('total', sumDecimalStrings(args.safes.map(({ total }) => total)))
    .with('safeCount', args.safes.length)
    .with('closedAt', faker.date.recent())
    .with('payload', { safes: args.safes })
    .build();
}

function safeWorth(total: string): ReadMonthEndSafe {
  const safe = readMonthEndSafeBuilder().build();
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

function createAssetGroups(): AssetGroups {
  const config = new FakeConfigurationService();
  config.set('reports.bridgedAssets', {});
  return new AssetGroups(config);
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
  let service: ReportsService;

  beforeEach(() => {
    vi.resetAllMocks();
    service = new ReportsService(
      membersRepository,
      subscriptionsRepository,
      monthEndBalancesRepository,
      liveReportReader,
      createAssetGroups(),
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
      expect(liveReportReader.read).not.toHaveBeenCalled();
    });

    it.each([
      [
        'getReports',
        (): Promise<unknown> => service.getReports({ spaceId, authPayload }),
      ],
      [
        'getReport',
        (): Promise<unknown> =>
          service.getReport({ spaceId, authPayload, period: '2026-11' }),
      ],
      [
        'getStatement',
        (): Promise<unknown> =>
          service.getStatement({ spaceId, authPayload, period: '2026-11' }),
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
        expect(liveReportReader.read).not.toHaveBeenCalled();
        expect(
          monthEndBalancesRepository.findBySpaceIdAndPeriod,
        ).not.toHaveBeenCalled();
      },
    );
  });

  describe('getReports', () => {
    it('lists the month ends and compares now with the newest complete one', async () => {
      const november = completeRow({
        periodEnd: '2026-11-30',
        fiatCode,
        safes: [safeWorth('150')],
      });
      const october = completeRow({
        periodEnd: '2026-10-31',
        fiatCode,
        safes: [safeWorth('100')],
      });
      monthEndBalancesRepository.findSummariesBySpaceId.mockResolvedValue([
        november,
        october,
      ]);
      liveReportReader.read.mockResolvedValue(
        liveSnapshot({ fiatCode, total: '175' }),
      );

      const reports = await service.getReports({ spaceId, authPayload });

      expect(reports.now).toMatchObject({
        period: NOW_PERIOD,
        total: '175',
        previousPeriod: '2026-11',
        change: '25',
      });
      expect(reports.periods).toMatchObject([
        { period: '2026-11', previousPeriod: '2026-10', change: '50' },
        { period: '2026-10', previousPeriod: null, change: null },
      ]);
      expect(
        monthEndBalancesRepository.findSummariesBySpaceId,
      ).toHaveBeenCalledWith({ spaceId, limit: 7 });
    });

    it('lists at most 6 month ends, the oldest compared with the 7th', async () => {
      const rows = Array.from({ length: 7 }, (_, index) =>
        completeRow({
          periodEnd: new Date(Date.UTC(2026, 11 - index, 0))
            .toISOString()
            .slice(0, 10),
          fiatCode,
          safes: [safeWorth(`${10 - index}`)],
        }),
      );
      monthEndBalancesRepository.findSummariesBySpaceId.mockResolvedValue(rows);
      liveReportReader.read.mockResolvedValue(liveSnapshot({ fiatCode }));

      const { periods } = await service.getReports({ spaceId, authPayload });

      expect(periods).toHaveLength(6);
      expect(periods[5]).toMatchObject({ period: '2026-06', change: '1' });
    });

    it('does not compare now with a month end in another currency', async () => {
      monthEndBalancesRepository.findSummariesBySpaceId.mockResolvedValue([
        completeRow({
          periodEnd: '2026-11-30',
          fiatCode: otherFiatCode,
          safes: [],
        }),
      ]);
      liveReportReader.read.mockResolvedValue(liveSnapshot({ fiatCode }));

      const { now } = await service.getReports({ spaceId, authPayload });

      expect(now).toMatchObject({ previousPeriod: null, change: null });
    });
  });

  describe('getReport', () => {
    it('compares a month end with the month before it', async () => {
      const before = safeWorth('100');
      const after = {
        ...before,
        total: '130',
        holdings: [{ ...before.holdings[0], value: '130' }],
      };
      const november = completeRow({
        periodEnd: '2026-11-30',
        fiatCode,
        safes: [after],
      });
      const october = completeRow({
        periodEnd: '2026-10-31',
        fiatCode,
        safes: [before],
      });
      monthEndBalancesRepository.findBySpaceIdAndPeriod.mockImplementation(
        ({ periodEnd }) =>
          Promise.resolve(
            { '2026-11-30': november, '2026-10-31': october }[periodEnd] ??
              null,
          ),
      );

      const report = await service.getReport({
        spaceId,
        authPayload,
        period: '2026-11',
      });

      expect(report).toMatchObject({
        period: '2026-11',
        comparable: true,
        previousPeriod: '2026-10',
        change: '30',
        bySafe: [{ address: before.address, change: '30' }],
      });
      expect(liveReportReader.read).not.toHaveBeenCalled();
    });

    it('compares now with the newest complete month end', async () => {
      const safe = safeWorth('80');
      monthEndBalancesRepository.findSummariesBySpaceId.mockResolvedValue([
        {
          ...completeRow({ periodEnd: '2026-11-30', fiatCode, safes: [] }),
          state: MonthEndBalanceState.Incomplete,
        },
        completeRow({ periodEnd: '2026-10-31', fiatCode, safes: [safe] }),
      ]);
      monthEndBalancesRepository.findBySpaceIdAndPeriod.mockResolvedValue(
        completeRow({ periodEnd: '2026-10-31', fiatCode, safes: [safe] }),
      );
      liveReportReader.read.mockResolvedValue(
        liveSnapshot({
          fiatCode,
          total: '100',
          safes: [{ ...safe, total: '100' }],
        }),
      );

      const report = await service.getReport({
        spaceId,
        authPayload,
        period: NOW_PERIOD,
      });

      expect(
        monthEndBalancesRepository.findBySpaceIdAndPeriod,
      ).toHaveBeenCalledWith({ spaceId, periodEnd: '2026-10-31' });
      expect(report).toMatchObject({
        period: NOW_PERIOD,
        previousPeriod: '2026-10',
        change: '20',
        bySafe: [{ change: '20' }],
      });
    });

    it('has no changes for the first month end', async () => {
      const november = completeRow({
        periodEnd: '2026-11-30',
        fiatCode,
        safes: [safeWorth('5')],
      });
      monthEndBalancesRepository.findBySpaceIdAndPeriod.mockImplementation(
        ({ periodEnd }) =>
          Promise.resolve(periodEnd === '2026-11-30' ? november : null),
      );

      const report = await service.getReport({
        spaceId,
        authPayload,
        period: '2026-11',
      });

      expect(report).toMatchObject({
        comparable: false,
        change: null,
        previousPeriod: null,
      });
    });

    it('rejects a month without a row', async () => {
      monthEndBalancesRepository.findBySpaceIdAndPeriod.mockResolvedValue(null);

      await expect(
        service.getReport({ spaceId, authPayload, period: '2026-11' }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'No report for this period',
          HttpStatus.NOT_FOUND,
        ),
      );
      expect(
        monthEndBalancesRepository.findBySpaceIdAndPeriod,
      ).toHaveBeenCalledWith({ spaceId, periodEnd: '2026-11-30' });
    });
  });

  describe('getStatement', () => {
    it('returns every holding of a month end, grouped by Safe', async () => {
      const safe = safeWorth('42');
      monthEndBalancesRepository.findBySpaceIdAndPeriod.mockResolvedValue(
        completeRow({ periodEnd: '2026-11-30', fiatCode, safes: [safe] }),
      );

      const statement = await service.getStatement({
        spaceId,
        authPayload,
        period: '2026-11',
      });

      expect(statement).toMatchObject({
        period: '2026-11',
        fiatCode,
        safes: [
          {
            address: safe.address,
            status: MonthEndSafeStatus.Read,
            total: '42',
            holdings: safe.holdings,
          },
        ],
      });
      expect(statement).not.toHaveProperty('change');
    });

    it('reads now live', async () => {
      liveReportReader.read.mockResolvedValue(liveSnapshot({ fiatCode }));

      const statement = await service.getStatement({
        spaceId,
        authPayload,
        period: NOW_PERIOD,
      });

      expect(liveReportReader.read).toHaveBeenCalledWith(spaceId);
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
        service.getStatement({ spaceId, authPayload, period: '2026-11' }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'No report for this period',
          HttpStatus.NOT_FOUND,
        ),
      );
    });
  });
});
