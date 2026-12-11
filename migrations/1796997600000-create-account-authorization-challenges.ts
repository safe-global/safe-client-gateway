// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAccountAuthorizationChallenges1796997600000
  implements MigrationInterface
{
  name = 'CreateAccountAuthorizationChallenges1796997600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "account_authorization_challenges" (
        "binding" varchar(64) PRIMARY KEY,
        "expires_at" timestamptz NOT NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_account_authorization_challenges_expires_at"
        ON "account_authorization_challenges" ("expires_at")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "account_authorization_challenges"');
  }
}
