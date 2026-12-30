// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAccountAuthorizationChallenges1796997600000
  implements MigrationInterface
{
  name = 'CreateAccountAuthorizationChallenges1796997600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "account_authorization_challenges" (
        "binding" varchar(64) NOT NULL,
        "expires_at" timestamptz NOT NULL,
        CONSTRAINT "PK_account_authorization_challenges_binding" PRIMARY KEY ("binding")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_account_authorization_challenges_expires_at"
        ON "account_authorization_challenges" ("expires_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "account_authorization_challenges"');
  }
}
