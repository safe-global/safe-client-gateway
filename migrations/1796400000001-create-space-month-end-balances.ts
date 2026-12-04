// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateSpaceMonthEndBalances1796400000001
  implements MigrationInterface
{
  name = 'CreateSpaceMonthEndBalances1796400000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // UQ_SMEB_space_id_period_end also indexes space_id, the FK.
    await queryRunner.query(`
      CREATE TABLE "space_month_end_balances" (
        "id" SERIAL NOT NULL,
        "space_id" integer NOT NULL,
        "period_end" date NOT NULL,
        "state" character varying(16) NOT NULL,
        "fiat_code" character varying(3) NOT NULL,
        "source" character varying(32) NOT NULL,
        "total" numeric,
        "safe_count" integer NOT NULL,
        "captured_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "closed_at" TIMESTAMP WITH TIME ZONE,
        "schema_version" integer NOT NULL,
        "payload" text NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_SMEB_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_SMEB_space_id_period_end" UNIQUE ("space_id", "period_end"),
        CONSTRAINT "FK_SMEB_space_id" FOREIGN KEY ("space_id")
          REFERENCES "spaces"("id") ON DELETE CASCADE,
        CONSTRAINT "CHK_SMEB_state" CHECK ("state" IN ('in_progress', 'complete', 'incomplete')),
        CONSTRAINT "CHK_SMEB_closed" CHECK (
          ("state" = 'in_progress') = ("closed_at" IS NULL)
          AND ("state" = 'in_progress') = ("total" IS NULL)
        )
      )
    `);
    // The capture reads the open rows of a period.
    await queryRunner.query(`
      CREATE INDEX "IDX_SMEB_period_end_state"
        ON "space_month_end_balances" ("period_end", "state")
    `);
    await queryRunner.query(`
      CREATE TRIGGER update_space_month_end_balances_updated_at
        BEFORE UPDATE ON "space_month_end_balances"
        FOR EACH ROW EXECUTE PROCEDURE update_updated_at()
    `);
    // A closed month end and the currency of a row never change.
    await queryRunner.query(`
      CREATE FUNCTION space_month_end_balances_immutable()
      RETURNS TRIGGER AS $$
      BEGIN
          IF OLD.state <> 'in_progress' THEN
              RAISE EXCEPTION 'space_month_end_balances row % is closed', OLD.id;
          END IF;
          IF NEW.fiat_code IS DISTINCT FROM OLD.fiat_code THEN
              RAISE EXCEPTION 'space_month_end_balances.fiat_code never changes';
          END IF;
          RETURN NEW;
      END;
      $$ language 'plpgsql';`);
    await queryRunner.query(`
      CREATE TRIGGER space_month_end_balances_immutable
        BEFORE UPDATE ON "space_month_end_balances"
        FOR EACH ROW EXECUTE PROCEDURE space_month_end_balances_immutable()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "space_month_end_balances"`);
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS space_month_end_balances_immutable`,
    );
  }
}
