// SPDX-License-Identifier: FSL-1.1-MIT
import { join } from 'node:path';
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigurationModule } from '#/config/configuration.module';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { DatabaseInitializeHook } from '#/datasources/db/v2/database-initialize.hook';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { DatabaseShutdownHook } from '#/datasources/db/v2/database-shutdown.hook';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { TestLoggingModule } from '#/logging/__tests__/test.logging.module';

describe('PostgresDatabaseModuleV2', () => {
  let lateQuery: Promise<unknown> | undefined;

  @Injectable()
  class LateQuery implements BeforeApplicationShutdown {
    constructor(
      @Inject(PostgresDatabaseService)
      private readonly postgresDatabaseService: PostgresDatabaseService,
    ) {}

    // Runs after every `onModuleDestroy` and before the HTTP server closes
    public async beforeApplicationShutdown(): Promise<void> {
      lateQuery = this.postgresDatabaseService.transaction((entityManager) =>
        entityManager.query('SELECT 1'),
      );
      await Promise.allSettled([lateQuery]);
    }
  }

  let moduleRef: TestingModule;
  let postgresqlService: PostgresDatabaseService;

  beforeAll(async () => {
    // We should not require an SSL connection if using the database provided
    // by GitHub actions
    const isCIContext = process.env.CI?.toLowerCase() === 'true';
    const baseConfiguration = configuration();
    const testConfiguration: typeof configuration = () => ({
      ...baseConfiguration,
      db: {
        ...baseConfiguration.db,
        connection: {
          postgres: {
            ...baseConfiguration.db.connection.postgres,
            ssl: {
              ...baseConfiguration.db.connection.postgres.ssl,
              enabled: !isCIContext,
              caPath: join(__dirname, '../../../../db_config/test/server.crt'),
            },
          },
        },
      },
    });

    moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRootAsync({
          imports: [ConfigModule],
          useFactory: async (configService: ConfigService) => {
            const typeormConfig = await configService.getOrThrow('db.orm');
            const postgresConfigObject = postgresConfig(
              await configService.getOrThrow('db.connection.postgres'),
            );

            return {
              ...typeormConfig,
              ...postgresConfigObject,
            };
          },
          inject: [ConfigService],
        }),
        TestLoggingModule,
        ConfigurationModule.register(testConfiguration),
        ConfigModule,
      ],
      providers: [
        DatabaseMigrator,
        DatabaseInitializeHook,
        DatabaseShutdownHook,
        PostgresDatabaseService,
        LateQuery,
      ],
    }).compile();

    postgresqlService = moduleRef.get<PostgresDatabaseService>(
      PostgresDatabaseService,
    );
  });

  it('Should establish a successful connection', async () => {
    const connection = await postgresqlService.initializeDatabaseConnection();

    await connection.query('SELECT now() as current_timestamp');
    await postgresqlService.destroyDatabaseConnection();
  });

  it('Should stay open for the last requests of an app that stops', async () => {
    const connection = await postgresqlService.initializeDatabaseConnection();

    await moduleRef.close();

    await expect(lateQuery).resolves.toBeDefined();
    expect(connection.isInitialized).toBe(false);
  });
});
