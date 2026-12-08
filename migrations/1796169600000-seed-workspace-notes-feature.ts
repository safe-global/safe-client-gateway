// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Seeds the `workspace_notes` feature. The Free tier grants none; a plan grants
 * it through its `FEATURE_WORKSPACE_NOTES` metadata.
 */
export class SeedWorkspaceNotesFeature1796169600000
  implements MigrationInterface
{
  name = 'SeedWorkspaceNotesFeature1796169600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO "features" ("key", "type", "description", "free_enabled", "free_quota", "free_value", "free_period") VALUES ('workspace_notes', 'binary', 'Workspace notes on Safe transactions, readable by Workspace members only', false, NULL, NULL, NULL) ON CONFLICT ("key") DO NOTHING`,
    );
  }

  // The dependents go first: both reference `features` with ON DELETE RESTRICT,
  // so undoing the seed discards the feature's purchased rows and counters.
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "space_feature_usage" WHERE "feature_id" IN (SELECT "id" FROM "features" WHERE "key" = 'workspace_notes')`,
    );
    await queryRunner.query(
      `DELETE FROM "subscription_entitlements" WHERE "feature_id" IN (SELECT "id" FROM "features" WHERE "key" = 'workspace_notes')`,
    );
    await queryRunner.query(
      `DELETE FROM "features" WHERE "key" = 'workspace_notes'`,
    );
  }
}
