// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { ConfigService } from '@nestjs/config';
import { DataSource, type Repository } from 'typeorm';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import type { ILoggingService } from '#/logging/logging.interface';
import { PolicyConfigurationRequest } from '#/modules/policies/datasources/entities/policy-configuration-request.entity.db';
import { policyConfigurationBuilder } from '#/modules/policies/domain/entities/__tests__/policy-configuration.builder';
import type { PolicyConfiguration } from '#/modules/policies/domain/entities/policy-configuration.entity';
import { SafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository';
import { configurationRoot } from '#/modules/policies/domain/utils/policy-configuration-root.utils';
import { createMockSpaceEncryptionService } from '#/modules/spaces/domain/__tests__/space-encryption.service.mock';

const mockLoggingService = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>;

describe('SafePolicyGuardConfigurationRequestsRepository', () => {
  let postgresDatabaseService: PostgresDatabaseService;
  let mockConfigService: MockedObject<ConfigService>;
  let encryptionService: ReturnType<typeof createMockSpaceEncryptionService>;
  let repository: SafePolicyGuardConfigurationRequestsRepository;
  let dbRepository: Repository<PolicyConfigurationRequest>;

  /** A real Space per test: `space_id` is a foreign key to `spaces`. */
  let spaceId: number;
  const testDatabaseName = faker.string.alpha({ length: 10, casing: 'lower' });
  const testConfiguration = configuration();

  const dataSource = new DataSource({
    ...postgresConfig({
      ...testConfiguration.db.connection.postgres,
      type: 'postgres',
      database: testDatabaseName,
    }),
    migrationsTableName: testConfiguration.db.orm.migrationsTableName,
    entities: [PolicyConfigurationRequest],
  });

  type StorableRequest = Parameters<
    SafePolicyGuardConfigurationRequestsRepository['create']
  >[0];

  /** A request whose root is the hash of its configurations. */
  function storableRequest(args?: {
    spaceId?: number;
    chainId?: string;
    safeAddress?: Address;
    configurations?: StorableRequest['configurations'];
  }): StorableRequest {
    const configurations = args?.configurations ?? [
      policyConfigurationBuilder().build(),
    ];

    return {
      spaceId: args?.spaceId ?? spaceId,
      chainId: args?.chainId ?? '11155111',
      safeAddress:
        args?.safeAddress ?? getAddress(faker.finance.ethereumAddress()),
      root: configurationRoot(configurations),
      configurations,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
    };
  }

  /** Inserts an active Space and returns its id. */
  async function insertSpace(): Promise<number> {
    const [{ id }] = await postgresDatabaseService
      .getDataSource()
      .query(
        `INSERT INTO "spaces" ("name", "status") VALUES ($1, 1) RETURNING "id"`,
        [faker.word.noun()],
      );
    return id;
  }

  beforeAll(async () => {
    const testDataSource = new DataSource({
      ...postgresConfig({
        ...testConfiguration.db.connection.postgres,
        type: 'postgres',
        database: 'postgres',
      }),
    });
    const testPostgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      testDataSource,
    );
    await testPostgresDatabaseService.initializeDatabaseConnection();
    await testPostgresDatabaseService
      .getDataSource()
      .query(`CREATE DATABASE ${testDatabaseName}`);
    await testPostgresDatabaseService.destroyDatabaseConnection();

    postgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      dataSource,
    );
    await postgresDatabaseService.initializeDatabaseConnection();

    mockConfigService = {
      getOrThrow: vi.fn().mockImplementation((key: string) => {
        if (key === 'db.migrator.numberOfRetries') {
          return testConfiguration.db.migrator.numberOfRetries;
        }
        if (key === 'db.migrator.retryAfterMs') {
          return testConfiguration.db.migrator.retryAfterMs;
        }
      }),
    } as MockedObject<ConfigService>;

    await new DatabaseMigrator(
      mockLoggingService,
      postgresDatabaseService,
      mockConfigService,
    ).migrate();

    dbRepository = await postgresDatabaseService.getRepository(
      PolicyConfigurationRequest,
    );
  });

  beforeEach(async () => {
    encryptionService = createMockSpaceEncryptionService();
    repository = new SafePolicyGuardConfigurationRequestsRepository(
      postgresDatabaseService,
      encryptionService,
    );
    spaceId = await insertSpace();
  });

  afterEach(async () => {
    await postgresDatabaseService
      .getDataSource()
      .query(`TRUNCATE "policy_configuration_requests"`);
  });

  afterAll(async () => {
    await postgresDatabaseService.destroyDatabaseConnection();

    const testDataSource = new DataSource({
      ...postgresConfig({
        ...testConfiguration.db.connection.postgres,
        type: 'postgres',
        database: 'postgres',
      }),
    });
    const testPostgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      testDataSource,
    );
    await testPostgresDatabaseService.initializeDatabaseConnection();
    await testPostgresDatabaseService
      .getDataSource()
      .query(`DROP DATABASE IF EXISTS ${testDatabaseName}`);
    await testPostgresDatabaseService.destroyDatabaseConnection();
  });

  describe('create', () => {
    it('should store a request with its configurations in hashed order', async () => {
      const configurations: [
        PolicyConfiguration,
        ...Array<PolicyConfiguration>,
      ] = [
        policyConfigurationBuilder().build(),
        policyConfigurationBuilder().build(),
        policyConfigurationBuilder().build(),
      ];
      const request = storableRequest({ configurations });

      await repository.create(request);

      const [stored] = await dbRepository.find();
      expect(stored).toMatchObject({
        spaceId: request.spaceId,
        chainId: request.chainId,
        safeAddress: request.safeAddress,
        safeAddressIndex: null,
        root: request.root,
        createdBy: request.createdBy,
      });
      expect(stored.configurations).toStrictEqual(configurations);
      expect(configurationRoot(stored.configurations)).toBe(request.root);
      expect(stored.createdAt).toBeInstanceOf(Date);
    });

    it('should store the ciphertext and blind index when encryption is enabled', async () => {
      const request = storableRequest();
      const ciphertext = `kms:v1:${faker.string.alphanumeric(32)}`;
      const addressIndex = faker.string.hexadecimal({ length: 64 });
      encryptionService.encryptSafeAddress.mockResolvedValue(ciphertext);
      encryptionService.safeAddressIndex.mockReturnValue(addressIndex);

      await repository.create(request);

      const [stored] = await dbRepository.find();
      expect(stored.safeAddress).toBe(ciphertext);
      expect(stored.safeAddressIndex).toBe(addressIndex);
      expect(encryptionService.encryptSafeAddress).toHaveBeenCalledWith(
        request.spaceId,
        request.safeAddress,
      );
    });

    it('should not store a re-submission again', async () => {
      const request = storableRequest();

      await repository.create(request);
      await repository.create({ ...request, createdBy: request.createdBy + 1 });

      const stored = await dbRepository.find();
      expect(stored).toHaveLength(1);
      // the first write wins; a retry does not rewrite the row
      expect(stored[0].createdBy).toBe(request.createdBy);
    });

    it('should store the same root of a Safe for each Space', async () => {
      const request = storableRequest();
      const otherSpaceId = await insertSpace();

      await repository.create(request);
      await repository.create({ ...request, spaceId: otherSpaceId });

      await expect(dbRepository.count()).resolves.toBe(2);
    });

    it('should keep the same root of two Safes apart', async () => {
      const request = storableRequest();

      await repository.create(request);
      await repository.create({
        ...request,
        safeAddress: getAddress(faker.finance.ethereumAddress()),
      });

      await expect(dbRepository.count()).resolves.toBe(2);
    });

    it('should keep the same root on two chains apart', async () => {
      const request = storableRequest();

      await repository.create(request);
      await repository.create({ ...request, chainId: '1' });

      await expect(dbRepository.count()).resolves.toBe(2);
    });
  });

  describe('table constraints', () => {
    it('should delete the stored requests of a deleted space', async () => {
      const request = storableRequest();
      const otherSpaceId = await insertSpace();
      await repository.create(request);
      await repository.create({ ...request, spaceId: otherSpaceId });

      await postgresDatabaseService
        .getDataSource()
        .query(`DELETE FROM "spaces" WHERE "id" = $1`, [spaceId]);

      await expect(dbRepository.countBy({ spaceId })).resolves.toBe(0);
      await expect(
        dbRepository.countBy({ spaceId: otherSpaceId }),
      ).resolves.toBe(1);
    });

    it('should reject an update of a stored request', async () => {
      const request = storableRequest();
      await repository.create(request);

      await expect(
        postgresDatabaseService
          .getDataSource()
          .query(
            `UPDATE "policy_configuration_requests" SET "created_by" = "created_by" + 1 WHERE "root" = $1`,
            [request.root],
          ),
      ).rejects.toThrow('policy_configuration_requests rows are immutable');
    });
  });

  describe('findBySafes', () => {
    it('should return the stored configurations of the given Safes only, oldest first', async () => {
      const first = storableRequest();
      const second = storableRequest();
      const third = storableRequest({ safeAddress: first.safeAddress });
      for (const request of [first, second, third, storableRequest()]) {
        await repository.create(request);
      }

      const stored = await repository.findBySafes({
        spaceId,
        safes: [
          { chainId: first.chainId, address: first.safeAddress },
          { chainId: second.chainId, address: second.safeAddress },
        ],
      });

      expect(stored).toStrictEqual(
        [first, second, third].map((request) => ({
          chainId: request.chainId,
          safeAddress: request.safeAddress,
          root: request.root,
          configurations: request.configurations,
          createdAt: expect.any(Date),
        })),
      );
    });

    it('should not return the requests of another Space', async () => {
      const request = storableRequest({ spaceId: await insertSpace() });
      await repository.create(request);

      await expect(
        repository.findBySafes({
          spaceId,
          safes: [{ chainId: request.chainId, address: request.safeAddress }],
        }),
      ).resolves.toStrictEqual([]);
    });

    it('should not return a Safe of the same address on another chain', async () => {
      const request = storableRequest();
      await repository.create(request);

      await expect(
        repository.findBySafes({
          spaceId,
          safes: [{ chainId: '1', address: request.safeAddress }],
        }),
      ).resolves.toStrictEqual([]);
    });

    it('should report the plaintext address when encryption is enabled', async () => {
      const request = storableRequest();
      encryptionService.safeAddressIndex.mockReturnValue(
        faker.string.hexadecimal({ length: 64 }),
      );
      encryptionService.encryptSafeAddress.mockResolvedValue(
        `kms:v1:${faker.string.alphanumeric(32)}`,
      );
      await repository.create(request);

      const [stored] = await repository.findBySafes({
        spaceId,
        safes: [{ chainId: request.chainId, address: request.safeAddress }],
      });

      expect(stored.safeAddress).toBe(request.safeAddress);
    });

    it('should return nothing for no Safes', async () => {
      await repository.create(storableRequest());

      await expect(
        repository.findBySafes({ spaceId, safes: [] }),
      ).resolves.toStrictEqual([]);
    });
  });

  describe('countBySpace', () => {
    it('should count the requests of every Safe in the Space only', async () => {
      const request = storableRequest();
      await repository.create(request);
      await repository.create(
        storableRequest({ safeAddress: request.safeAddress }),
      );
      await repository.create(storableRequest());
      await repository.create(
        storableRequest({ spaceId: await insertSpace() }),
      );

      await expect(repository.countBySpace(spaceId)).resolves.toBe(3);
    });
  });

  describe('findRootsBySafe', () => {
    it('should return the stored roots of the given Safe only', async () => {
      const first = storableRequest();
      const second = storableRequest({ safeAddress: first.safeAddress });
      for (const request of [first, second, storableRequest()]) {
        await repository.create(request);
      }

      const roots = await repository.findRootsBySafe({
        spaceId,
        safe: { chainId: first.chainId, address: first.safeAddress },
      });

      expect(roots.toSorted()).toStrictEqual(
        [first.root, second.root].toSorted(),
      );
    });

    it('should not return the roots of another Space', async () => {
      const request = storableRequest({ spaceId: await insertSpace() });
      await repository.create(request);

      await expect(
        repository.findRootsBySafe({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
        }),
      ).resolves.toStrictEqual([]);
    });

    it('should not return a Safe of the same address on another chain', async () => {
      const request = storableRequest();
      await repository.create(request);

      await expect(
        repository.findRootsBySafe({
          spaceId,
          safe: { chainId: '1', address: request.safeAddress },
        }),
      ).resolves.toStrictEqual([]);
    });

    it('should match the Safe by its blind index when encryption is enabled', async () => {
      const request = storableRequest();
      encryptionService.safeAddressIndex.mockReturnValue(
        faker.string.hexadecimal({ length: 64 }),
      );
      encryptionService.encryptSafeAddress.mockResolvedValue(
        `kms:v1:${faker.string.alphanumeric(32)}`,
      );
      await repository.create(request);

      await expect(
        repository.findRootsBySafe({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
        }),
      ).resolves.toStrictEqual([request.root]);
    });
  });

  describe('findByRoot', () => {
    it('should return the configurations stored under the root of the Safe only', async () => {
      const request = storableRequest();
      const otherRoot = storableRequest({ safeAddress: request.safeAddress });
      for (const stored of [request, otherRoot, storableRequest()]) {
        await repository.create(stored);
      }

      await expect(
        repository.findByRoot({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
          root: request.root,
        }),
      ).resolves.toStrictEqual({
        chainId: request.chainId,
        safeAddress: request.safeAddress,
        root: request.root,
        configurations: request.configurations,
        createdAt: expect.any(Date),
      });
    });

    it('should return null for a root that is not stored', async () => {
      const request = storableRequest();
      await repository.create(request);

      await expect(
        repository.findByRoot({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
          root: storableRequest().root,
        }),
      ).resolves.toBeNull();
    });

    it('should not return the root of the Safe in another Space', async () => {
      const request = storableRequest({ spaceId: await insertSpace() });
      await repository.create(request);

      await expect(
        repository.findByRoot({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
          root: request.root,
        }),
      ).resolves.toBeNull();
    });

    it('should not return the root of another Safe', async () => {
      const request = storableRequest();
      await repository.create(request);

      await expect(
        repository.findByRoot({
          spaceId,
          safe: {
            chainId: request.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
          root: request.root,
        }),
      ).resolves.toBeNull();
    });

    it('should not return a Safe of the same address on another chain', async () => {
      const request = storableRequest();
      await repository.create(request);

      await expect(
        repository.findByRoot({
          spaceId,
          safe: { chainId: '1', address: request.safeAddress },
          root: request.root,
        }),
      ).resolves.toBeNull();
    });

    it('should match the Safe by its blind index and report the plaintext address when encryption is enabled', async () => {
      const request = storableRequest();
      encryptionService.safeAddressIndex.mockReturnValue(
        faker.string.hexadecimal({ length: 64 }),
      );
      encryptionService.encryptSafeAddress.mockResolvedValue(
        `kms:v1:${faker.string.alphanumeric(32)}`,
      );
      await repository.create(request);

      await expect(
        repository.findByRoot({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
          root: request.root,
        }),
      ).resolves.toMatchObject({
        safeAddress: request.safeAddress,
        root: request.root,
        configurations: request.configurations,
      });
    });
  });

  describe('delete', () => {
    it('should delete only the given root of the Safe', async () => {
      const deleted = storableRequest();
      const kept = storableRequest({ safeAddress: deleted.safeAddress });
      await repository.create(deleted);
      await repository.create(kept);
      const safe = { chainId: deleted.chainId, address: deleted.safeAddress };

      await repository.delete({ spaceId, safe, root: deleted.root });

      await expect(
        repository.findBySafes({ spaceId, safes: [safe] }),
      ).resolves.toStrictEqual([expect.objectContaining({ root: kept.root })]);
    });

    it('should not delete the root of the Safe in another Space', async () => {
      const request = storableRequest({ spaceId: await insertSpace() });
      await repository.create(request);

      await repository.delete({
        spaceId,
        safe: { chainId: request.chainId, address: request.safeAddress },
        root: request.root,
      });

      await expect(dbRepository.count()).resolves.toBe(1);
    });

    it('should match the Safe by its blind index when encryption is enabled', async () => {
      const request = storableRequest();
      encryptionService.safeAddressIndex.mockReturnValue(
        faker.string.hexadecimal({ length: 64 }),
      );
      encryptionService.encryptSafeAddress.mockResolvedValue(
        `kms:v1:${faker.string.alphanumeric(32)}`,
      );
      await repository.create(request);
      const safe = { chainId: request.chainId, address: request.safeAddress };

      await repository.delete({ spaceId, safe, root: request.root });

      await expect(
        repository.findBySafes({ spaceId, safes: [safe] }),
      ).resolves.toStrictEqual([]);
    });
  });
});
