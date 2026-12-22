// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * One policy configuration request per Safe transaction and root, instead of
 * one per root.
 *
 * - `safe_tx_hash` is the `requestConfiguration` transaction the row was
 *   verified against: KMS ciphertext with `safe_tx_hash_index` its blind index
 *   when encryption is enabled, otherwise the plaintext hash and NULL.
 * - Rows stored before keep a NULL hash. NULLs are distinct in a unique
 *   index, so they stay one per root as they were written.
 */
export class PolicyConfigurationRequestsPerTransaction1797953400000
  implements MigrationInterface
{
  name = 'PolicyConfigurationRequestsPerTransaction1797953400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "policy_configuration_requests" ADD "safe_tx_hash" text, ADD "safe_tx_hash_index" text`,
    );
    await queryRunner.query(`DROP INDEX "UQ_PCR_space_chain_safe_root_plain"`);
    await queryRunner.query(`DROP INDEX "UQ_PCR_space_chain_safeIndex_root"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_PCR_space_chain_safe_tx_root_plain" ON "policy_configuration_requests" ("space_id", "chain_id", "safe_address", "safe_tx_hash", "root") WHERE "safe_address_index" IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_PCR_space_chain_safeIndex_txIndex_root" ON "policy_configuration_requests" ("space_id", "chain_id", "safe_address_index", "safe_tx_hash_index", "root") WHERE "safe_address_index" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The per-root key holds one request per root: keep the first, as reads do.
    await queryRunner.query(`
      DELETE FROM "policy_configuration_requests" AS "later"
      USING "policy_configuration_requests" AS "first"
      WHERE "later"."space_id" = "first"."space_id"
        AND "later"."chain_id" = "first"."chain_id"
        AND COALESCE("later"."safe_address_index", "later"."safe_address") = COALESCE("first"."safe_address_index", "first"."safe_address")
        AND "later"."root" = "first"."root"
        AND ("later"."created_at", "later"."id") > ("first"."created_at", "first"."id")
    `);
    await queryRunner.query(
      `DROP INDEX "UQ_PCR_space_chain_safeIndex_txIndex_root"`,
    );
    await queryRunner.query(
      `DROP INDEX "UQ_PCR_space_chain_safe_tx_root_plain"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_PCR_space_chain_safe_root_plain" ON "policy_configuration_requests" ("space_id", "chain_id", "safe_address", "root") WHERE "safe_address_index" IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_PCR_space_chain_safeIndex_root" ON "policy_configuration_requests" ("space_id", "chain_id", "safe_address_index", "root") WHERE "safe_address_index" IS NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "policy_configuration_requests" DROP COLUMN "safe_tx_hash_index", DROP COLUMN "safe_tx_hash"`,
    );
  }
}
