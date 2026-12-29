// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';

@Injectable()
export class DatabaseShutdownHook implements OnApplicationShutdown {
  public constructor(
    @Inject(PostgresDatabaseService)
    private readonly postgresDatabaseService: PostgresDatabaseService,
  ) {}

  /** Once the HTTP server has closed, so that its last requests can finish. */
  public async onApplicationShutdown(): Promise<void> {
    await this.postgresDatabaseService.destroyDatabaseConnection();
  }
}
