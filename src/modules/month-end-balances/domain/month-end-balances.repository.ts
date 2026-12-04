// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { LessThan } from 'typeorm';
import { z } from 'zod';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { SpaceMonthEndBalance } from '#/modules/month-end-balances/datasources/entities/space-month-end-balance.entity.db';
import {
  MONTH_END_PAYLOAD_VERSION,
  type MonthEndBalance,
  type MonthEndBalanceRow,
  MonthEndBalanceState,
  type MonthEndBalancesPayload,
  MonthEndBalancesPayloadSchema,
  type MonthEndBalanceTotals,
  type MonthEndBalanceUpdate,
  type MonthEndSafeIdentity,
  MonthEndSafeStatus,
  PeriodEndSchema,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import type { IMonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository.interface';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';

const InsertedRowsSchema = z.array(z.object({ id: z.number() }));

/** A row has a total once closed, and none while in progress. */
function assertClosedWithTotal(args: {
  id: MonthEndBalanceRow['id'];
  state: MonthEndBalanceRow['state'];
  payload: MonthEndBalancesPayload;
}): void {
  const isInProgress = args.state === MonthEndBalanceState.InProgress;
  if (isInProgress !== (args.payload.total === null)) {
    throw new Error(
      `Month end ${args.id} in state ${args.state} must ` +
        `${isInProgress ? 'not have' : 'have'} a total.`,
    );
  }
}

@Injectable()
export class MonthEndBalancesRepository implements IMonthEndBalancesRepository {
  public constructor(
    @Inject(PostgresDatabaseService)
    private readonly postgresDatabaseService: PostgresDatabaseService,
    @Inject(SpaceEncryptionService)
    private readonly spaceEncryptionService: SpaceEncryptionService,
  ) {}

  public async createInProgress(args: {
    spaceId: MonthEndBalanceRow['spaceId'];
    periodEnd: MonthEndBalanceRow['periodEnd'];
    fiatCode: MonthEndBalanceRow['fiatCode'];
    source: MonthEndBalanceRow['source'];
    capturedAt: MonthEndBalanceRow['capturedAt'];
    safes: Array<MonthEndSafeIdentity>;
  }): Promise<boolean> {
    // Parsed, so the encryption context is the date the column stores.
    const periodEnd = PeriodEndSchema.parse(args.periodEnd);
    const payload = MonthEndBalancesPayloadSchema.parse({
      total: null,
      safeCount: args.safes.length,
      safes: args.safes.map((safe) => ({
        ...safe,
        status: MonthEndSafeStatus.Pending,
      })),
    });
    const repository =
      await this.postgresDatabaseService.getRepository(SpaceMonthEndBalance);
    const result = await repository
      .createQueryBuilder()
      .insert()
      .values({
        spaceId: args.spaceId,
        periodEnd,
        state: MonthEndBalanceState.InProgress,
        fiatCode: args.fiatCode,
        source: args.source,
        capturedAt: args.capturedAt,
        closedAt: null,
        schemaVersion: MONTH_END_PAYLOAD_VERSION,
        payload: await this.spaceEncryptionService.encryptMonthEndPayload(
          args.spaceId,
          periodEnd,
          payload,
        ),
      })
      .orIgnore()
      .returning(['id'])
      .execute();
    // An ignored insert returns no row.
    return InsertedRowsSchema.parse(result.raw).length === 1;
  }

  public async findSpaceIdsByPeriod(
    periodEnd: MonthEndBalanceRow['periodEnd'],
  ): Promise<Array<MonthEndBalanceRow['spaceId']>> {
    const repository =
      await this.postgresDatabaseService.getRepository(SpaceMonthEndBalance);
    const rows = await repository.find({
      select: { spaceId: true },
      where: { periodEnd },
    });
    return rows.map((row) => row.spaceId);
  }

  public async findInProgressIds(
    periodEnd: MonthEndBalanceRow['periodEnd'],
  ): Promise<Array<MonthEndBalanceRow['id']>> {
    const repository =
      await this.postgresDatabaseService.getRepository(SpaceMonthEndBalance);
    const rows = await repository.find({
      select: { id: true },
      where: { periodEnd, state: MonthEndBalanceState.InProgress },
      order: { id: 'ASC' },
    });
    return rows.map((row) => row.id);
  }

  public async findInProgressIdsBefore(
    periodEnd: MonthEndBalanceRow['periodEnd'],
  ): Promise<Array<MonthEndBalanceRow['id']>> {
    const repository =
      await this.postgresDatabaseService.getRepository(SpaceMonthEndBalance);
    const rows = await repository.find({
      select: { id: true },
      where: {
        periodEnd: LessThan(periodEnd),
        state: MonthEndBalanceState.InProgress,
      },
      order: { id: 'ASC' },
    });
    return rows.map((row) => row.id);
  }

  public async findById(
    id: MonthEndBalanceRow['id'],
  ): Promise<MonthEndBalance | null> {
    const repository =
      await this.postgresDatabaseService.getRepository(SpaceMonthEndBalance);
    const row = await repository.findOne({ where: { id } });
    return row ? await this.decrypt(row) : null;
  }

  public async findBySpaceIdAndPeriod(args: {
    spaceId: MonthEndBalanceRow['spaceId'];
    periodEnd: MonthEndBalanceRow['periodEnd'];
  }): Promise<MonthEndBalance | null> {
    const repository =
      await this.postgresDatabaseService.getRepository(SpaceMonthEndBalance);
    const row = await repository.findOne({
      where: { spaceId: args.spaceId, periodEnd: args.periodEnd },
    });
    return row ? await this.decrypt(row) : null;
  }

  public async findTotalsBySpaceId(args: {
    spaceId: MonthEndBalanceRow['spaceId'];
    limit: number;
  }): Promise<Array<MonthEndBalanceTotals>> {
    const repository =
      await this.postgresDatabaseService.getRepository(SpaceMonthEndBalance);
    const rows = await repository.find({
      where: { spaceId: args.spaceId },
      order: { periodEnd: 'DESC' },
      take: args.limit,
    });
    return await Promise.all(
      rows.map(async (row) => {
        const { payload, ...columns } = await this.decrypt(row);
        return {
          ...columns,
          total: payload.total,
          safeCount: payload.safeCount,
        };
      }),
    );
  }

  public async findNewestComplete(
    spaceId: MonthEndBalanceRow['spaceId'],
  ): Promise<MonthEndBalance | null> {
    const repository =
      await this.postgresDatabaseService.getRepository(SpaceMonthEndBalance);
    const row = await repository.findOne({
      where: { spaceId, state: MonthEndBalanceState.Complete },
      order: { periodEnd: 'DESC' },
    });
    return row ? await this.decrypt(row) : null;
  }

  public async advanceInProgress(args: {
    id: MonthEndBalanceRow['id'];
    advance: (current: MonthEndBalance) => MonthEndBalanceUpdate;
  }): Promise<MonthEndBalance | null> {
    return await this.postgresDatabaseService.transaction(
      async (entityManager) => {
        const row = await entityManager.findOne(SpaceMonthEndBalance, {
          where: { id: args.id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!row || row.state !== MonthEndBalanceState.InProgress) {
          return null;
        }
        const current = await this.decrypt(row);
        const next = args.advance(current);
        const payload = MonthEndBalancesPayloadSchema.parse(next.payload);
        assertClosedWithTotal({ id: args.id, state: next.state, payload });
        await entityManager.update(
          SpaceMonthEndBalance,
          { id: args.id },
          {
            state: next.state,
            closedAt: next.closedAt,
            payload: await this.spaceEncryptionService.encryptMonthEndPayload(
              row.spaceId,
              row.periodEnd,
              payload,
            ),
          },
        );
        return { ...current, ...next, payload };
      },
    );
  }

  private async decrypt(row: SpaceMonthEndBalance): Promise<MonthEndBalance> {
    if (row.schemaVersion !== MONTH_END_PAYLOAD_VERSION) {
      throw new Error(
        `Month end ${row.id} has payload schema version ${row.schemaVersion}; ` +
          `this version reads ${MONTH_END_PAYLOAD_VERSION}.`,
      );
    }
    const payload = await this.spaceEncryptionService.decryptMonthEndPayload(
      row.spaceId,
      row.periodEnd,
      row.payload,
    );
    return { ...row, payload: MonthEndBalancesPayloadSchema.parse(payload) };
  }
}
