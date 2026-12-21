// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Seeds the internal `paid_features_on_trial` flag. A subscription sets it
 * through its `FEATURE_PAID_FEATURES_ON_TRIAL` metadata to lift the trial
 * withholding of paid-plan-only features. It configures the subscription and
 * is never published in the API.
 */
export class SeedPaidFeaturesOnTrialFeature1797871466037
  implements MigrationInterface
{
  name = 'SeedPaidFeaturesOnTrialFeature1797871466037';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO "features" ("key", "type", "description", "free_enabled", "free_quota", "free_value", "free_period") VALUES ('paid_features_on_trial', 'binary', 'Internal: grants paid-plan-only features during a trial', false, NULL, NULL, NULL) ON CONFLICT ("key") DO NOTHING`,
    );
  }

  // The dependents go first: both reference `features` with ON DELETE RESTRICT,
  // so undoing the seed discards the feature's purchased rows and counters.
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "space_feature_usage" WHERE "feature_id" IN (SELECT "id" FROM "features" WHERE "key" = 'paid_features_on_trial')`,
    );
    await queryRunner.query(
      `DELETE FROM "subscription_entitlements" WHERE "feature_id" IN (SELECT "id" FROM "features" WHERE "key" = 'paid_features_on_trial')`,
    );
    await queryRunner.query(
      `DELETE FROM "features" WHERE "key" = 'paid_features_on_trial'`,
    );
  }
}
