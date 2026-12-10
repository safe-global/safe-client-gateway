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
 * - `IDX_PCR_created_at` served the removed retention prune and nothing else.
 */
export class PolicyConfigurationRequestsPerTransaction1796950000000
  implements MigrationInterface
{
  name = 'PolicyConfigurationRequestsPerTransaction1796950000000';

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
    await queryRunner.query(`DROP INDEX "IDX_PCR_created_at"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The per-root key cannot hold several requests of one root: keep the latest.
    await queryRunner.query(`
      DELETE FROM "policy_configuration_requests" AS "older"
      USING "policy_configuration_requests" AS "newer"
      WHERE "older"."space_id" = "newer"."space_id"
        AND "older"."chain_id" = "newer"."chain_id"
        AND COALESCE("older"."safe_address_index", "older"."safe_address") = COALESCE("newer"."safe_address_index", "newer"."safe_address")
        AND "older"."root" = "newer"."root"
        AND ("older"."created_at", "older"."id") < ("newer"."created_at", "newer"."id")
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_PCR_created_at" ON "policy_configuration_requests" ("created_at")`,
    );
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
