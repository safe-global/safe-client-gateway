// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

// No index: nothing filters on this column. Missing keys get their default in
// code, so existing rows need no backfill.
export class AddSpaceSettings1796400000000 implements MigrationInterface {
  name = 'AddSpaceSettings1796400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "spaces" ADD "settings" jsonb NOT NULL DEFAULT '{}'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "spaces" DROP COLUMN "settings"`);
  }
}
