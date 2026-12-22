// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets a policy configuration request be marked as deleted, keeping its
 * configurations. Every other column stays immutable.
 */
export class PolicyConfigurationRequestsDeletedAt1797958823000
  implements MigrationInterface
{
  name = 'PolicyConfigurationRequestsDeletedAt1797958823000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "policy_configuration_requests" ADD "deleted_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `DROP TRIGGER policy_configuration_requests_no_update ON policy_configuration_requests`,
    );
    await queryRunner.query(`
      CREATE TRIGGER policy_configuration_requests_no_update
        BEFORE UPDATE ON policy_configuration_requests
        FOR EACH ROW
        WHEN (to_jsonb(OLD) - 'deleted_at' IS DISTINCT FROM to_jsonb(NEW) - 'deleted_at')
        EXECUTE PROCEDURE policy_configuration_requests_immutable();`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER policy_configuration_requests_no_update ON policy_configuration_requests`,
    );
    await queryRunner.query(`
      CREATE TRIGGER policy_configuration_requests_no_update
        BEFORE UPDATE ON policy_configuration_requests
        FOR EACH ROW EXECUTE PROCEDURE policy_configuration_requests_immutable();`);
    await queryRunner.query(
      `ALTER TABLE "policy_configuration_requests" DROP COLUMN "deleted_at"`,
    );
  }
}
