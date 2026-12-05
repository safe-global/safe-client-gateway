// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stores Workspace notes on Safe transactions.
 *
 * - One note per Space, chain and safeTxHash. A nested proposal's note is
 *   written on the child transaction only.
 * - `safe_address`, `safe_tx_hash` and `note` are KMS ciphertext under the
 *   Space context when encryption is enabled; otherwise plaintext.
 *   `safe_tx_hash_index` is the blind index of the hash, or NULL when
 *   encryption is disabled. Uniqueness is split by mode, as in `space_safes`.
 *   The safeTxHash is stored lowercased.
 * - `space_id` cascades. No FK to users - a note outlives its author's
 *   account - and none to `space_safes`, so a Safe removed and re-added
 *   gets its notes back.
 * - Rows are immutable: a trigger rejects every `UPDATE`.
 */
export class CreateSpaceTransactionNotes1796169600001
  implements MigrationInterface
{
  name = 'CreateSpaceTransactionNotes1796169600001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "space_transaction_notes" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "space_id" integer NOT NULL,
        "chain_id" character varying(78) NOT NULL,
        "safe_address" text NOT NULL,
        "safe_tx_hash" text NOT NULL,
        "safe_tx_hash_index" text,
        "note" text NOT NULL,
        -- no FK: the row must survive user deletion
        "created_by" integer NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_STN_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_STN_space_id" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_STN_space_chain_hash_plain" ON "space_transaction_notes" ("space_id", "chain_id", "safe_tx_hash") WHERE "safe_tx_hash_index" IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_STN_space_chain_hashIndex" ON "space_transaction_notes" ("space_id", "chain_id", "safe_tx_hash_index") WHERE "safe_tx_hash_index" IS NOT NULL`,
    );
    // The partial unique indexes cannot serve the space_id cascade.
    await queryRunner.query(
      `CREATE INDEX "IDX_STN_space_id" ON "space_transaction_notes" ("space_id")`,
    );

    await queryRunner.query(`
      CREATE FUNCTION space_transaction_notes_block_update()
      RETURNS TRIGGER AS $$
      BEGIN
          RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME;
      END;
      $$ language 'plpgsql';`);
    await queryRunner.query(`
      CREATE TRIGGER space_transaction_notes_no_update
        BEFORE UPDATE ON space_transaction_notes
        FOR EACH ROW EXECUTE PROCEDURE space_transaction_notes_block_update();`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "space_transaction_notes"`);
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS space_transaction_notes_block_update`,
    );
  }
}
