// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DropPolicyConfigurationRequestPruneIndex1796949999999
  implements MigrationInterface
{
  name = 'DropPolicyConfigurationRequestPruneIndex1796949999999';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_PCR_created_at"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "IDX_PCR_created_at" ON "policy_configuration_requests" ("created_at")`,
    );
  }
}
