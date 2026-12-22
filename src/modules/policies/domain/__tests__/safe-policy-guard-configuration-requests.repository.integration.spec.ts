// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { ConfigService } from '@nestjs/config';
import { DataSource, type Repository } from 'typeorm';
import { type Address, getAddress, type Hex, zeroHash } from 'viem';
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
import { PolicyConfigurationRequestsPerTransaction1797953400000 } from '../../../../../migrations/1797953400000-policy-configuration-requests-per-transaction';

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
      safeTxHash: randomHash(),
      root: configurationRoot(configurations),
      configurations,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
    };
  }

  function randomHash(): Hex {
    return faker.string.hexadecimal({ length: 64, casing: 'lower' }) as Hex;
  }

  /** Inserts a row at a given time; those stored before the hash was kept have none. */
  async function insertRow(
    request: Omit<StorableRequest, 'safeTxHash'> & { safeTxHash: Hex | null },
    createdAt: Date,
  ): Promise<void> {
    await postgresDatabaseService
      .getDataSource()
      .query(
        `INSERT INTO "policy_configuration_requests" ("space_id", "chain_id", "safe_address", "safe_tx_hash", "root", "configurations", "created_by", "created_at") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          request.spaceId,
          request.chainId,
          request.safeAddress,
          request.safeTxHash,
          request.root,
          JSON.stringify(request.configurations),
          request.createdBy,
          createdAt,
        ],
      );
  }

  /** Encrypts to a fresh ciphertext per call, as KMS does. */
  function enableEncryption(): void {
    const encrypt = (): Promise<string> =>
      Promise.resolve(`kms:v1:${faker.string.alphanumeric(32)}`);
    encryptionService.encryptSafeAddress.mockImplementation(encrypt);
    encryptionService.encryptPolicyRequestSafeTxHash.mockImplementation(
      encrypt,
    );
    encryptionService.safeAddressIndex.mockImplementation(
      (address) => `index:${address}`,
    );
    encryptionService.policyRequestSafeTxHashIndex.mockImplementation(
      (safeTxHash) => `index:${safeTxHash}`,
    );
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
        safeTxHash: request.safeTxHash,
        safeTxHashIndex: null,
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
      const hashCiphertext = `kms:v1:${faker.string.alphanumeric(32)}`;
      const addressIndex = faker.string.hexadecimal({ length: 64 });
      const hashIndex = faker.string.hexadecimal({ length: 64 });
      encryptionService.encryptSafeAddress.mockResolvedValue(ciphertext);
      encryptionService.safeAddressIndex.mockReturnValue(addressIndex);
      encryptionService.encryptPolicyRequestSafeTxHash.mockResolvedValue(
        hashCiphertext,
      );
      encryptionService.policyRequestSafeTxHashIndex.mockReturnValue(hashIndex);

      await repository.create(request);

      const [stored] = await dbRepository.find();
      expect(stored.safeAddress).toBe(ciphertext);
      expect(stored.safeAddressIndex).toBe(addressIndex);
      expect(stored.safeTxHash).toBe(hashCiphertext);
      expect(stored.safeTxHashIndex).toBe(hashIndex);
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

  describe('several transactions of one root', () => {
    it.each([
      ['disabled', (): void => {}],
      ['enabled', enableEncryption],
    ])(
      'should store one row each and read one entry with encryption %s',
      async (_, setUp) => {
        setUp();
        const request = storableRequest();
        const other = { ...request, safeTxHash: randomHash() };
        const safe = { chainId: request.chainId, address: request.safeAddress };

        for (const submitted of [request, other, request]) {
          await repository.create(submitted);
        }

        await expect(dbRepository.count()).resolves.toBe(2);
        const entry = expect.objectContaining({
          safeAddress: request.safeAddress,
          root: request.root,
        });
        await expect(
          repository.findBySafes({ spaceId, safes: [safe] }),
        ).resolves.toStrictEqual([entry]);
        await expect(
          repository.findRootsBySafe({ spaceId, safe }),
        ).resolves.toStrictEqual([request.root, request.root]);
        for (const [safeTxHash, root, isStored] of [
          [other.safeTxHash, request.root, true],
          [randomHash(), request.root, false],
          [other.safeTxHash, storableRequest().root, false],
        ] as const) {
          await expect(
            repository.exists({ spaceId, safe, safeTxHash, root }),
          ).resolves.toBe(isStored);
        }

        await repository.delete({ spaceId, safe, root: request.root });

        await expect(dbRepository.count()).resolves.toBe(0);
      },
    );

    it('should read the first request, next to later rows with and without a transaction hash', async () => {
      const request = storableRequest();
      const safe = { chainId: request.chainId, address: request.safeAddress };
      const later = faker.date.future();
      // First by insertion and by index, so only `created_at` puts them last.
      for (const safeTxHash of [zeroHash, null]) {
        await insertRow({ ...request, safeTxHash }, later);
      }
      await repository.create(request);

      await expect(dbRepository.count()).resolves.toBe(3);
      const [bySafes] = await repository.findBySafes({
        spaceId,
        safes: [safe],
      });
      const byRoot = await repository.findByRoot({
        spaceId,
        safe,
        root: request.root,
      });
      expect(bySafes.createdAt.getTime()).toBeLessThan(later.getTime());
      expect(byRoot).toStrictEqual(bySafes);
    });
  });

  describe('migration per transaction', () => {
    it('should keep the first row per root on the way down, without a hash on the way up', async () => {
      const request = storableRequest();
      const created = faker.date.past();
      await repository.create(request);
      await repository.create({ ...request, safeTxHash: randomHash() });
      await insertRow({ ...request, safeTxHash: null }, created);
      const migration =
        new PolicyConfigurationRequestsPerTransaction1797953400000();
      const queryRunner = postgresDatabaseService
        .getDataSource()
        .createQueryRunner();
      const uniqueIndexes = async (): Promise<Array<string>> =>
        (
          await queryRunner.query(
            `SELECT "indexname" FROM "pg_indexes" WHERE "tablename" = 'policy_configuration_requests' AND "indexname" LIKE 'UQ_%' ORDER BY "indexname"`,
          )
        ).map(({ indexname }: { indexname: string }) => indexname);

      await queryRunner.startTransaction();
      try {
        await migration.down(queryRunner);
        await expect(
          queryRunner.query(
            `SELECT "created_at" FROM "policy_configuration_requests"`,
          ),
        ).resolves.toStrictEqual([{ created_at: created }]);
        await expect(uniqueIndexes()).resolves.toStrictEqual([
          'UQ_PCR_space_chain_safeIndex_root',
          'UQ_PCR_space_chain_safe_root_plain',
        ]);

        await migration.up(queryRunner);
        await expect(
          queryRunner.query(
            `SELECT "safe_tx_hash", "safe_tx_hash_index" FROM "policy_configuration_requests"`,
          ),
        ).resolves.toStrictEqual([
          { safe_tx_hash: null, safe_tx_hash_index: null },
        ]);
        await expect(uniqueIndexes()).resolves.toStrictEqual([
          'UQ_PCR_space_chain_safeIndex_root_txIndex',
          'UQ_PCR_space_chain_safe_root_tx_plain',
        ]);
      } finally {
        await queryRunner.rollbackTransaction();
        await queryRunner.release();
      }
    });

    it.each([{ encrypted: false }, { encrypted: true }])(
      'should keep the root of every other Space, chain and Safe on the way down (encrypted: $encrypted)',
      async ({ encrypted }) => {
        if (encrypted) {
          enableEncryption();
        }
        const request = storableRequest();
        for (const kept of [
          request,
          { ...request, spaceId: await insertSpace() },
          { ...request, chainId: '1' },
          {
            ...request,
            safeAddress: getAddress(faker.finance.ethereumAddress()),
          },
          storableRequest({ safeAddress: request.safeAddress }),
        ]) {
          await repository.create(kept);
        }
        const kept = await dbRepository.find({ select: { id: true } });
        await repository.create({ ...request, safeTxHash: randomHash() });
        const queryRunner = postgresDatabaseService
          .getDataSource()
          .createQueryRunner();

        await queryRunner.startTransaction();
        try {
          await new PolicyConfigurationRequestsPerTransaction1797953400000().down(
            queryRunner,
          );
          const left: Array<{ id: string }> = await queryRunner.query(
            `SELECT "id" FROM "policy_configuration_requests"`,
          );
          expect(left.map(({ id }) => id).sort()).toStrictEqual(
            kept.map(({ id }) => id).sort(),
          );
          expect(left).toHaveLength(5);
        } finally {
          await queryRunner.rollbackTransaction();
          await queryRunner.release();
        }
      },
    );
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

    it.each([{ encrypted: false }, { encrypted: true }])(
      'should return a root shared by two Safes and two chains for each (encrypted: $encrypted)',
      async ({ encrypted }) => {
        if (encrypted) {
          enableEncryption();
        }
        const request = storableRequest();
        const requests = [
          request,
          { ...request, chainId: '1' },
          {
            ...request,
            safeAddress: getAddress(faker.finance.ethereumAddress()),
          },
        ];
        for (const stored of requests) {
          await repository.create(stored);
        }

        const stored = await repository.findBySafes({
          spaceId,
          safes: requests.map(({ chainId, safeAddress }) => ({
            chainId,
            address: safeAddress,
          })),
        });

        expect(
          stored.map(({ chainId, safeAddress, root }) => ({
            chainId,
            safeAddress,
            root,
          })),
        ).toStrictEqual(
          requests.map(({ chainId, safeAddress, root }) => ({
            chainId,
            safeAddress,
            root,
          })),
        );
      },
    );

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
