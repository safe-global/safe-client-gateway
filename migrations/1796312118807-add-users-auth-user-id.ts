// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds `users.auth_user_id`: the user's UUID in safe-auth-service. Nullable
 * until it is backfilled. Unique, so one safe-auth-service user maps to at most
 * one CGW user. Nothing reads or writes it yet.
 */
export class AddUsersAuthUserId1796312118807 implements MigrationInterface {
  name = 'AddUsersAuthUserId1796312118807';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "auth_user_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD CONSTRAINT "UQ_users_auth_user_id" UNIQUE ("auth_user_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP CONSTRAINT "UQ_users_auth_user_id"`,
    );
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "auth_user_id"`);
  }
}
