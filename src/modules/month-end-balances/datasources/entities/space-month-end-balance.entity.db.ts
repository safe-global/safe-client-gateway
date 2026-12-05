// SPDX-License-Identifier: FSL-1.1-MIT
import { Column, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';
import type {
  MonthEndBalanceRow,
  MonthEndBalanceState,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';

/**
 * One month end of one Workspace. Triggers reject any change to a closed row
 * and to `fiat_code`.
 */
@Entity('space_month_end_balances')
@Unique('UQ_SMEB_space_id_period_end', ['spaceId', 'periodEnd'])
@Index('IDX_SMEB_period_end_state', ['periodEnd', 'state'])
export class SpaceMonthEndBalance implements MonthEndBalanceRow {
  @PrimaryGeneratedColumn({ primaryKeyConstraintName: 'PK_SMEB_id' })
  id!: number;

  // FK_SMEB_space_id, ON DELETE CASCADE, lives in the migration.
  @Column({ name: 'space_id', type: 'integer', update: false })
  spaceId!: number;

  // pg returns `date` as a YYYY-MM-DD string, never shifted by a time zone.
  @Column({ name: 'period_end', type: 'date', update: false })
  periodEnd!: string;

  @Column({ type: 'varchar', length: 16 })
  state!: MonthEndBalanceState;

  @Column({ name: 'fiat_code', type: 'varchar', length: 3, update: false })
  fiatCode!: string;

  @Column({ type: 'varchar', length: 32, update: false })
  source!: MonthEndBalanceRow['source'];

  // pg returns `numeric` as a string, so no digit is lost.
  @Column({ type: 'numeric', nullable: true })
  total!: string | null;

  @Column({ name: 'safe_count', type: 'integer', update: false })
  safeCount!: number;

  @Column({
    name: 'captured_at',
    type: 'timestamp with time zone',
    update: false,
  })
  capturedAt!: Date;

  @Column({
    name: 'closed_at',
    type: 'timestamp with time zone',
    nullable: true,
  })
  closedAt!: Date | null;

  @Column({ name: 'schema_version', type: 'integer', update: false })
  schemaVersion!: number;

  // JSON encrypted by KMS under the space-scoped context; plaintext JSON
  // while encryption is disabled.
  @Column({ type: 'text' })
  payload!: string;

  @Column({
    name: 'created_at',
    type: 'timestamp with time zone',
    default: () => 'CURRENT_TIMESTAMP',
    update: false,
  })
  createdAt!: Date;

  @Column({
    name: 'updated_at',
    type: 'timestamp with time zone',
    default: () => 'CURRENT_TIMESTAMP',
    update: false,
  })
  updatedAt!: Date;
}
