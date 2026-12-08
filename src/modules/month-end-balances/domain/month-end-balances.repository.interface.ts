// SPDX-License-Identifier: FSL-1.1-MIT
import type {
  MonthEndBalance,
  MonthEndBalanceRow,
  MonthEndBalanceTotals,
  MonthEndBalanceUpdate,
  MonthEndSafeIdentity,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';

export const IMonthEndBalancesRepository = Symbol(
  'IMonthEndBalancesRepository',
);

export interface IMonthEndBalancesRepository {
  /**
   * Inserts an `in_progress` row whose Safes are all pending. A Workspace has
   * at most one row per period: when it has one, nothing is written.
   *
   * @returns whether the row was inserted
   */
  createInProgress(args: {
    spaceId: MonthEndBalanceRow['spaceId'];
    periodEnd: MonthEndBalanceRow['periodEnd'];
    fiatCode: MonthEndBalanceRow['fiatCode'];
    source: MonthEndBalanceRow['source'];
    capturedAt: MonthEndBalanceRow['capturedAt'];
    safes: Array<MonthEndSafeIdentity>;
  }): Promise<boolean>;

  /** The Workspaces that have a row for a period, in any state. */
  findSpaceIdsByPeriod(
    periodEnd: MonthEndBalanceRow['periodEnd'],
  ): Promise<Array<MonthEndBalanceRow['spaceId']>>;

  /** The ids of the open rows of a period, oldest first. */
  findInProgressIds(
    periodEnd: MonthEndBalanceRow['periodEnd'],
  ): Promise<Array<MonthEndBalanceRow['id']>>;

  /**
   * The ids of the open rows of the periods before `periodEnd`, oldest first:
   * rows whose capture ended without closing them.
   */
  findInProgressIdsBefore(
    periodEnd: MonthEndBalanceRow['periodEnd'],
  ): Promise<Array<MonthEndBalanceRow['id']>>;

  /**
   * Reads a row with its payload decrypted.
   *
   * @param id - The row ID
   * @returns The row, or null when it does not exist
   * @throws When the payload has another schema version or fails validation
   */
  findById(id: MonthEndBalanceRow['id']): Promise<MonthEndBalance | null>;

  /**
   * Reads the row of a Workspace for a period, with its payload decrypted.
   *
   * @param args.spaceId - The Workspace ID
   * @param args.periodEnd - The last day of the month, such as `2026-11-30`
   * @returns The row, or null when the Workspace has none for the period
   * @throws When the payload has another schema version or fails validation
   */
  findBySpaceIdAndPeriod(args: {
    spaceId: MonthEndBalanceRow['spaceId'];
    periodEnd: MonthEndBalanceRow['periodEnd'];
  }): Promise<MonthEndBalance | null>;

  /**
   * The newest rows of a Workspace first, with the totals of their decrypted
   * payloads and without their Safes.
   *
   * @throws When a payload has another schema version or fails validation
   */
  findTotalsBySpaceId(args: {
    spaceId: MonthEndBalanceRow['spaceId'];
    limit: number;
  }): Promise<Array<MonthEndBalanceTotals>>;

  /**
   * Reads the newest complete row of a Workspace, however old, with its
   * payload decrypted.
   *
   * @param spaceId - The Workspace ID
   * @returns The row, or null when the Workspace has no complete row
   * @throws When the payload has another schema version or fails validation
   */
  findNewestComplete(
    spaceId: MonthEndBalanceRow['spaceId'],
  ): Promise<MonthEndBalance | null>;

  /**
   * Locks an open row, applies `advance` to it and saves the result, in
   * one transaction. Two writers of one row run one after the other, each on
   * the result of the one before.
   *
   * @returns the saved row, or null when the row is closed or does not exist
   * @throws When the update leaves a closed row without a total, or an open
   * row with one
   */
  advanceInProgress(args: {
    id: MonthEndBalanceRow['id'];
    advance: (current: MonthEndBalance) => MonthEndBalanceUpdate;
  }): Promise<MonthEndBalance | null>;
}
