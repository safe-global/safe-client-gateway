// SPDX-License-Identifier: FSL-1.1-MIT
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNotificationSubscriptionsDeviceIdIndex1798449600000
  implements MigrationInterface
{
  name = 'AddNotificationSubscriptionsDeviceIdIndex1798449600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "idx_notification_subscriptions_device_id" ON "notification_subscriptions" ("push_notification_device_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "idx_notification_subscriptions_device_id"`,
    );
  }
}
