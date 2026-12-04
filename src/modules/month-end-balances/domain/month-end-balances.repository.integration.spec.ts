// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { MockedObject } from 'vitest';
import { ZodError } from 'zod';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { INDEX_KEY_LENGTH } from '#/datasources/kms/encryption.constants';
import type { IKmsService } from '#/datasources/kms/kms.service.interface';
import { KmsEncryptionService } from '#/datasources/kms/kms-encryption.service';
import type { ILoggingService } from '#/logging/logging.interface';
import { SpaceMonthEndBalance } from '#/modules/month-end-balances/datasources/entities/space-month-end-balance.entity.db';
import {
  fetchedMonthEndSafeBuilder,
  monthEndSafeIdentityBuilder,
} from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  type MonthEndBalance,
  MonthEndBalanceSource,
  MonthEndBalanceState,
  type MonthEndBalanceUpdate,
  type MonthEndSafeIdentity,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  getPeriodEndBefore,
  getPreviousPeriodEnd,
} from '#/modules/month-end-balances/domain/helpers/period-end.helpers';
import { MonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';

const mockLoggingService = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>;

/** KMS doubled at the AWS boundary; the envelope encryption is real. */
const identityKms: IKmsService = {
  generateDataKey: () =>
    Promise.resolve({
      plaintextKey: Buffer.alloc(INDEX_KEY_LENGTH, 7),
      wrappedKey: Buffer.alloc(INDEX_KEY_LENGTH, 7),
    }),
  encrypt: (args) => Promise.resolve(Buffer.from(args.plaintext)),
  decrypt: (args) => Promise.resolve(Buffer.from(args.ciphertext)),
};

describe('MonthEndBalancesRepository', () => {
  let postgresDatabaseService: PostgresDatabaseService;
  let repository: MonthEndBalancesRepository;

  const testDatabaseName = faker.string.alpha({ length: 10, casing: 'lower' });
  const testConfiguration = configuration();
  const dataSource = new DataSource({
    ...postgresConfig({
      ...testConfiguration.db.connection.postgres,
      type: 'postgres',
      database: testDatabaseName,
    }),
    migrationsTableName: testConfiguration.db.orm.migrationsTableName,
    entities: [SpaceMonthEndBalance],
  });

  beforeAll(async () => {
    const adminDataSource = new DataSource({
      ...postgresConfig({
        ...testConfiguration.db.connection.postgres,
        type: 'postgres',
        database: 'postgres',
      }),
    });
    const adminDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      adminDataSource,
    );
    await adminDatabaseService.initializeDatabaseConnection();
    await adminDatabaseService
      .getDataSource()
      .query(`CREATE DATABASE ${testDatabaseName}`);
    await adminDatabaseService.destroyDatabaseConnection();

    postgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      dataSource,
    );
    await postgresDatabaseService.initializeDatabaseConnection();
    const migratorConfig = {
      getOrThrow: vi
        .fn()
        .mockImplementation((key: string) =>
          key === 'db.migrator.numberOfRetries'
            ? testConfiguration.db.migrator.numberOfRetries
            : testConfiguration.db.migrator.retryAfterMs,
        ),
    } as MockedObject<ConfigService>;
    await new DatabaseMigrator(
      mockLoggingService,
      postgresDatabaseService,
      migratorConfig,
    ).migrate();

    const encryptionConfig = new FakeConfigurationService();
    encryptionConfig.set('encryption.enabled', true);
    repository = new MonthEndBalancesRepository(
      postgresDatabaseService,
      new SpaceEncryptionService(
        new KmsEncryptionService(encryptionConfig, identityKms),
      ),
    );
  });

  afterEach(async () => {
    await dataSource.query('DELETE FROM spaces');
  });

  afterAll(async () => {
    await postgresDatabaseService.destroyDatabaseConnection();
  });

  async function insertSpace(): Promise<number> {
    const [row] = await dataSource.query(
      'INSERT INTO spaces (name, status) VALUES ($1, 1) RETURNING id',
      [faker.word.noun()],
    );
    return row.id;
  }

  function periodEnd(): string {
    return getPeriodEndBefore(faker.date.past());
  }

  async function createRow(args: {
    spaceId: number;
    periodEnd: string;
    safes?: Array<MonthEndSafeIdentity>;
    fiatCode?: string;
  }): Promise<boolean> {
    return await repository.createInProgress({
      spaceId: args.spaceId,
      periodEnd: args.periodEnd,
      fiatCode: args.fiatCode ?? faker.finance.currencyCode(),
      source: MonthEndBalanceSource.Zerion,
      capturedAt: faker.date.recent(),
      safes: args.safes ?? [monthEndSafeIdentityBuilder().build()],
    });
  }

  async function findRow(
    spaceId: number,
    period: string,
  ): Promise<MonthEndBalance> {
    const row = await repository.findBySpaceIdAndPeriod({
      spaceId,
      periodEnd: period,
    });
    if (!row) {
      throw new Error(`No month end ${period} for space ${spaceId}`);
    }
    return row;
  }

  function complete(current: MonthEndBalance): MonthEndBalanceUpdate {
    return {
      state: MonthEndBalanceState.Complete,
      closedAt: new Date(),
      payload: { ...current.payload, total: '0' },
    };
  }

  describe('createInProgress', () => {
    it('inserts an in-progress row whose Safes are all pending', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();
      const safes = [
        monthEndSafeIdentityBuilder().build(),
        monthEndSafeIdentityBuilder().build(),
      ];
      const fiatCode = faker.finance.currencyCode();

      await expect(
        createRow({ spaceId, periodEnd: period, safes, fiatCode }),
      ).resolves.toBe(true);

      await expect(findRow(spaceId, period)).resolves.toMatchObject({
        spaceId,
        periodEnd: period,
        state: MonthEndBalanceState.InProgress,
        fiatCode,
        source: MonthEndBalanceSource.Zerion,
        closedAt: null,
        schemaVersion: 1,
        payload: {
          total: null,
          safeCount: 2,
          safes: safes.map((safe) => ({
            ...safe,
            status: MonthEndSafeStatus.Pending,
          })),
        },
      });
    });

    it('stores the payload encrypted, without any address in the clear', async () => {
      const spaceId = await insertSpace();
      const safe = monthEndSafeIdentityBuilder().build();
      await createRow({ spaceId, periodEnd: periodEnd(), safes: [safe] });

      const [stored] = await dataSource.query(
        'SELECT payload FROM space_month_end_balances WHERE space_id = $1',
        [spaceId],
      );

      expect(stored.payload).toMatch(/^kms:v1:/);
      expect(stored.payload).not.toContain(safe.address);
    });

    it('writes nothing when the Workspace already has a row for the period', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();
      const [fiatCode, otherFiatCode] = faker.helpers.uniqueArray(
        () => faker.finance.currencyCode(),
        2,
      );
      await createRow({ spaceId, periodEnd: period, fiatCode });

      await expect(
        createRow({ spaceId, periodEnd: period, fiatCode: otherFiatCode }),
      ).resolves.toBe(false);

      const [{ count }] = await dataSource.query(
        'SELECT count(*)::int AS count FROM space_month_end_balances WHERE space_id = $1',
        [spaceId],
      );
      expect(count).toBe(1);
      await expect(findRow(spaceId, period)).resolves.toMatchObject({
        fiatCode,
      });
    });

    it('creates only one row when two runs create it at once', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();

      const created = await Promise.all([
        createRow({ spaceId, periodEnd: period }),
        createRow({ spaceId, periodEnd: period }),
      ]);

      expect(created.filter(Boolean)).toHaveLength(1);
    });

    it('rejects a period end that is not a plain date, so no row is left unreadable', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();

      await expect(
        createRow({ spaceId, periodEnd: `${period}T00:00:00Z` }),
      ).rejects.toThrow(ZodError);

      await expect(
        repository.findBySpaceIdAndPeriod({ spaceId, periodEnd: period }),
      ).resolves.toBeNull();
    });

    it('rejects a second row for the same period at the database', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();
      await createRow({ spaceId, periodEnd: period });

      await expect(
        dataSource.query(
          `INSERT INTO space_month_end_balances
             (space_id, period_end, state, fiat_code, source,
              captured_at, schema_version, payload)
           VALUES ($1, $2, 'in_progress', $3, 'zerion', now(), 1, '{}')`,
          [spaceId, period, faker.finance.currencyCode()],
        ),
      ).rejects.toThrow(/UQ_SMEB_space_id_period_end/);
    });
  });

  describe('advanceInProgress', () => {
    it('saves the advanced row', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();
      await createRow({ spaceId, periodEnd: period });
      const { id } = await findRow(spaceId, period);
      const fetched = fetchedMonthEndSafeBuilder().build();
      const closedAt = new Date();

      const saved = await repository.advanceInProgress({
        id,
        advance: () => ({
          state: MonthEndBalanceState.Complete,
          closedAt,
          payload: { total: fetched.total, safeCount: 1, safes: [fetched] },
        }),
      });

      const expected = {
        state: MonthEndBalanceState.Complete,
        closedAt,
        payload: { total: fetched.total, safeCount: 1, safes: [fetched] },
      };
      expect(saved).toMatchObject(expected);
      await expect(findRow(spaceId, period)).resolves.toMatchObject(expected);
    });

    it('runs two writers of one row one after the other', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();
      const safes = [
        monthEndSafeIdentityBuilder().build(),
        monthEndSafeIdentityBuilder().build(),
      ];
      await createRow({ spaceId, periodEnd: period, safes });
      const { id } = await findRow(spaceId, period);
      const markFetched =
        (index: number) =>
        (current: MonthEndBalance): MonthEndBalanceUpdate => ({
          state: MonthEndBalanceState.InProgress,
          closedAt: null,
          payload: {
            ...current.payload,
            safes: current.payload.safes.map((safe, i) =>
              i === index
                ? fetchedMonthEndSafeBuilder()
                    .with('chainId', safe.chainId)
                    .with('address', safe.address)
                    .with('name', safe.name)
                    .build()
                : safe,
            ),
          },
        });

      await Promise.all([
        repository.advanceInProgress({ id, advance: markFetched(0) }),
        repository.advanceInProgress({ id, advance: markFetched(1) }),
      ]);

      const row = await findRow(spaceId, period);
      expect(row.payload.safes.map((safe) => safe.status)).toEqual([
        MonthEndSafeStatus.Fetched,
        MonthEndSafeStatus.Fetched,
      ]);
    });

    it('leaves a closed row as it is', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();
      await createRow({ spaceId, periodEnd: period });
      const { id } = await findRow(spaceId, period);
      await repository.advanceInProgress({ id, advance: complete });
      const advance = vi.fn(complete);

      await expect(
        repository.advanceInProgress({ id, advance }),
      ).resolves.toBeNull();
      expect(advance).not.toHaveBeenCalled();
    });

    it('returns null for a row that does not exist', async () => {
      await expect(
        repository.advanceInProgress({
          id: faker.number.int({ min: 1, max: 1_000_000 }),
          advance: complete,
        }),
      ).resolves.toBeNull();
    });

    it('rejects a payload that does not match the schema and saves nothing', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();
      await createRow({ spaceId, periodEnd: period });
      const { id } = await findRow(spaceId, period);

      await expect(
        repository.advanceInProgress({
          id,
          advance: (current) => ({
            ...complete(current),
            payload: {
              total: '0',
              safeCount: 1,
              safes: [
                fetchedMonthEndSafeBuilder()
                  .with('total', faker.word.noun())
                  .build(),
              ],
            },
          }),
        }),
      ).rejects.toThrow(ZodError);
      await expect(findRow(spaceId, period)).resolves.toMatchObject({
        state: MonthEndBalanceState.InProgress,
      });
    });

    it.each([
      ['closes a row without a total', MonthEndBalanceState.Complete, null],
      ['keeps a row open with a total', MonthEndBalanceState.InProgress, '0'],
    ])(
      'rejects an update that %s and saves nothing',
      async (_, state, total) => {
        const spaceId = await insertSpace();
        const period = periodEnd();
        await createRow({ spaceId, periodEnd: period });
        const { id } = await findRow(spaceId, period);

        await expect(
          repository.advanceInProgress({
            id,
            advance: (current) => ({
              state,
              closedAt:
                state === MonthEndBalanceState.InProgress ? null : new Date(),
              payload: { ...current.payload, total },
            }),
          }),
        ).rejects.toThrow(/total/);
        await expect(findRow(spaceId, period)).resolves.toMatchObject({
          state: MonthEndBalanceState.InProgress,
          payload: { total: null },
        });
      },
    );
  });

  describe('payload encryption', () => {
    async function movePayload(args: {
      from: { spaceId: number; periodEnd: string };
      to: { spaceId: number; periodEnd: string };
    }): Promise<void> {
      await dataSource.query(
        `UPDATE space_month_end_balances SET payload = (
           SELECT payload FROM space_month_end_balances
           WHERE space_id = $1 AND period_end = $2
         ) WHERE space_id = $3 AND period_end = $4`,
        [
          args.from.spaceId,
          args.from.periodEnd,
          args.to.spaceId,
          args.to.periodEnd,
        ],
      );
    }

    it('reads a payload back under its own month', async () => {
      const spaceId = await insertSpace();
      const safe = monthEndSafeIdentityBuilder().build();
      const period = periodEnd();
      await createRow({ spaceId, periodEnd: period, safes: [safe] });

      await expect(findRow(spaceId, period)).resolves.toMatchObject({
        payload: {
          safes: [{ ...safe, status: MonthEndSafeStatus.Pending }],
        },
      });
    });

    it('fails to read a payload moved into another month, as any failed decryption', async () => {
      const [spaceId, otherSpaceId] = [
        await insertSpace(),
        await insertSpace(),
      ];
      const period = periodEnd();
      const thisMonth = { spaceId, periodEnd: period };
      const previousMonth = {
        spaceId,
        periodEnd: getPreviousPeriodEnd(period),
      };
      const otherSpace = { spaceId: otherSpaceId, periodEnd: period };
      await Promise.all(
        [thisMonth, previousMonth, otherSpace].map((row) => createRow(row)),
      );
      await movePayload({ from: thisMonth, to: previousMonth });
      await movePayload({ from: thisMonth, to: otherSpace });

      const monthError = await findRow(spaceId, previousMonth.periodEnd).catch(
        (error: unknown) => error,
      );
      const spaceError = await findRow(
        otherSpaceId,
        otherSpace.periodEnd,
      ).catch((error: unknown) => error);

      expect(monthError).toBeInstanceOf(Error);
      expect(monthError).toEqual(spaceError);
      await expect(
        findRow(spaceId, thisMonth.periodEnd),
      ).resolves.toBeDefined();
    });
  });

  describe('database rules', () => {
    it('rejects any change to a closed row', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();
      await createRow({ spaceId, periodEnd: period });
      const { id } = await findRow(spaceId, period);
      await repository.advanceInProgress({ id, advance: complete });

      await expect(
        dataSource.query(
          `UPDATE space_month_end_balances SET closed_at = now() WHERE id = $1`,
          [id],
        ),
      ).rejects.toThrow(/is closed/);
    });

    it('rejects a change of the currency of a row', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();
      const [fiatCode, otherFiatCode] = faker.helpers.uniqueArray(
        () => faker.finance.currencyCode(),
        2,
      );
      await createRow({ spaceId, periodEnd: period, fiatCode });

      await expect(
        dataSource.query(
          `UPDATE space_month_end_balances SET fiat_code = $2 WHERE space_id = $1`,
          [spaceId, otherFiatCode],
        ),
      ).rejects.toThrow(/fiat_code never changes/);
    });

    it('rejects a closed row without a closing time', async () => {
      const spaceId = await insertSpace();
      const period = periodEnd();
      await createRow({ spaceId, periodEnd: period });

      await expect(
        dataSource.query(
          `UPDATE space_month_end_balances
             SET state = 'complete' WHERE space_id = $1`,
          [spaceId],
        ),
      ).rejects.toThrow(/CHK_SMEB_closed/);
    });

    it('deletes the rows of a deleted Workspace', async () => {
      const spaceId = await insertSpace();
      await createRow({ spaceId, periodEnd: periodEnd() });

      await dataSource.query('DELETE FROM spaces WHERE id = $1', [spaceId]);

      const [{ count }] = await dataSource.query(
        'SELECT count(*)::int AS count FROM space_month_end_balances',
      );
      expect(count).toBe(0);
    });
  });

  describe('reads', () => {
    it('finds the open rows of a period only', async () => {
      const period = periodEnd();
      const [openSpaceId, closedSpaceId, otherPeriodSpaceId] =
        await Promise.all([insertSpace(), insertSpace(), insertSpace()]);
      await createRow({ spaceId: openSpaceId, periodEnd: period });
      await createRow({ spaceId: closedSpaceId, periodEnd: period });
      await createRow({
        spaceId: otherPeriodSpaceId,
        periodEnd: getPreviousPeriodEnd(period),
      });
      const closed = await findRow(closedSpaceId, period);
      await repository.advanceInProgress({
        id: closed.id,
        advance: complete,
      });
      const open = await findRow(openSpaceId, period);

      await expect(repository.findInProgressIds(period)).resolves.toEqual([
        open.id,
      ]);
    });

    it('finds the open rows of the periods before a period', async () => {
      const period = periodEnd();
      const earlier = getPreviousPeriodEnd(period);
      const [staleSpaceId, closedSpaceId, currentSpaceId] = await Promise.all([
        insertSpace(),
        insertSpace(),
        insertSpace(),
      ]);
      await createRow({ spaceId: staleSpaceId, periodEnd: earlier });
      await createRow({ spaceId: closedSpaceId, periodEnd: earlier });
      await createRow({ spaceId: currentSpaceId, periodEnd: period });
      const closed = await findRow(closedSpaceId, earlier);
      await repository.advanceInProgress({ id: closed.id, advance: complete });
      const [stale, current] = await Promise.all([
        findRow(staleSpaceId, earlier),
        findRow(currentSpaceId, period),
      ]);

      const ids = await repository.findInProgressIdsBefore(period);

      expect(ids).toContain(stale.id);
      expect(ids).not.toContain(closed.id);
      expect(ids).not.toContain(current.id);
    });

    it('finds the Workspaces with a row for a period, open or closed', async () => {
      const period = periodEnd();
      const [openSpaceId, closedSpaceId, otherPeriodSpaceId] =
        await Promise.all([insertSpace(), insertSpace(), insertSpace()]);
      await insertSpace();
      await createRow({ spaceId: openSpaceId, periodEnd: period });
      await createRow({ spaceId: closedSpaceId, periodEnd: period });
      await createRow({
        spaceId: otherPeriodSpaceId,
        periodEnd: getPreviousPeriodEnd(period),
      });
      await repository.advanceInProgress({
        id: (await findRow(closedSpaceId, period)).id,
        advance: complete,
      });

      const spaceIds = await repository.findSpaceIdsByPeriod(period);

      expect(spaceIds.sort((a, b) => a - b)).toEqual(
        [openSpaceId, closedSpaceId].sort((a, b) => a - b),
      );
    });

    it('lists the newest totals of a Workspace first, up to the limit', async () => {
      const spaceId = await insertSpace();
      const newest = periodEnd();
      const previous = getPreviousPeriodEnd(newest);
      const oldest = getPreviousPeriodEnd(previous);
      for (const period of [oldest, newest, previous]) {
        await createRow({ spaceId, periodEnd: period });
      }
      const newestRow = await findRow(spaceId, newest);
      await repository.advanceInProgress({
        id: newestRow.id,
        advance: complete,
      });

      const totals = await repository.findTotalsBySpaceId({
        spaceId,
        limit: 2,
      });

      expect(totals).toEqual([
        expect.objectContaining({
          periodEnd: newest,
          state: MonthEndBalanceState.Complete,
          total: '0',
          safeCount: 1,
        }),
        expect.objectContaining({
          periodEnd: previous,
          state: MonthEndBalanceState.InProgress,
          total: null,
          safeCount: 1,
        }),
      ]);
      expect(totals[0]).not.toHaveProperty('payload');
    });

    it('finds the newest complete row behind newer open and incomplete rows', async () => {
      const spaceId = await insertSpace();
      const periodEnds = [periodEnd()];
      while (periodEnds.length < 9) {
        periodEnds.push(
          getPreviousPeriodEnd(periodEnds[periodEnds.length - 1]),
        );
      }
      for (const end of periodEnds) {
        await createRow({ spaceId, periodEnd: end });
      }
      const [baseline, older] = await Promise.all(
        periodEnds.slice(7).map((end) => findRow(spaceId, end)),
      );
      for (const { id } of [baseline, older]) {
        await repository.advanceInProgress({ id, advance: complete });
      }
      const incomplete = await findRow(spaceId, periodEnds[0]);
      await repository.advanceInProgress({
        id: incomplete.id,
        advance: (current) => ({
          ...complete(current),
          state: MonthEndBalanceState.Incomplete,
        }),
      });

      await expect(
        repository.findNewestComplete(spaceId),
      ).resolves.toMatchObject({
        id: baseline.id,
        periodEnd: periodEnds[7],
        state: MonthEndBalanceState.Complete,
        payload: { total: '0' },
      });
    });

    it('finds no complete row for a Workspace without one', async () => {
      const spaceId = await insertSpace();
      await createRow({ spaceId, periodEnd: periodEnd() });

      await expect(repository.findNewestComplete(spaceId)).resolves.toBeNull();
    });

    it('returns null for a period without a row', async () => {
      const spaceId = await insertSpace();

      await expect(
        repository.findBySpaceIdAndPeriod({ spaceId, periodEnd: periodEnd() }),
      ).resolves.toBeNull();
    });
  });
});
