// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { ConfigService } from '@nestjs/config';
import { DataSource, type Repository } from 'typeorm';
import { type Address, getAddress, type Hex } from 'viem';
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
    safeTxHash?: Hex;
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
      safeTxHash: args?.safeTxHash ?? randomHash(),
      root: configurationRoot(configurations),
      configurations,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
    };
  }

  function randomHash(): Hex {
    return faker.string.hexadecimal({ length: 64, casing: 'lower' }) as Hex;
  }

  /** Inserts a row as stored before the transaction hash was kept. */
  async function insertRowWithoutHash(request: StorableRequest): Promise<void> {
    await postgresDatabaseService
      .getDataSource()
      .query(
        `INSERT INTO "policy_configuration_requests" ("space_id", "chain_id", "safe_address", "root", "configurations", "created_by") VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          request.spaceId,
          request.chainId,
          request.safeAddress,
          request.root,
          JSON.stringify(request.configurations),
          request.createdBy,
        ],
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

    it('should store the transaction hash ciphertext and blind index when encryption is enabled', async () => {
      const request = storableRequest();
      const ciphertext = `kms:v1:${faker.string.alphanumeric(32)}`;
      const hashIndex = faker.string.hexadecimal({ length: 64 });
      encryptionService.safeAddressIndex.mockReturnValue(
        faker.string.hexadecimal({ length: 64 }),
      );
      encryptionService.encryptPolicyRequestSafeTxHash.mockResolvedValue(
        ciphertext,
      );
      encryptionService.policyRequestSafeTxHashIndex.mockReturnValue(hashIndex);

      await repository.create(request);

      const [stored] = await dbRepository.find();
      expect(stored.safeTxHash).toBe(ciphertext);
      expect(stored.safeTxHashIndex).toBe(hashIndex);
      expect(
        encryptionService.encryptPolicyRequestSafeTxHash,
      ).toHaveBeenCalledWith(request.spaceId, request.safeTxHash);
    });

    it('should store the transaction hash in lowercase', async () => {
      const hash = randomHash();
      const request = storableRequest({
        safeTxHash: `0x${hash.slice(2).toUpperCase()}`,
      });

      await repository.create(request);

      const [stored] = await dbRepository.find();
      expect(stored.safeTxHash).toBe(hash);
    });

    it('should not store a re-submission of the same transaction again', async () => {
      const request = storableRequest();

      await repository.create(request);
      await repository.create({ ...request, createdBy: request.createdBy + 1 });

      const stored = await dbRepository.find();
      expect(stored).toHaveLength(1);
      // the first write wins; a retry does not rewrite the row
      expect(stored[0].createdBy).toBe(request.createdBy);
    });

    it('should not store a re-submission of the same transaction again when encryption is enabled', async () => {
      const request = storableRequest();
      encryptionService.safeAddressIndex.mockReturnValue(
        faker.string.hexadecimal({ length: 64 }),
      );
      encryptionService.policyRequestSafeTxHashIndex.mockReturnValue(
        faker.string.hexadecimal({ length: 64 }),
      );
      // the ciphertext differs per encryption; only the index can match
      encryptionService.encryptPolicyRequestSafeTxHash.mockImplementation(() =>
        Promise.resolve(`kms:v1:${faker.string.alphanumeric(32)}`),
      );

      await repository.create(request);
      await repository.create(request);

      await expect(dbRepository.count()).resolves.toBe(1);
    });

    it('should store a row for each transaction of the same root', async () => {
      const request = storableRequest();

      await repository.create(request);
      await repository.create({ ...request, safeTxHash: randomHash() });

      await expect(dbRepository.count()).resolves.toBe(2);
    });

    it('should store a transaction of a root stored without a transaction hash', async () => {
      const request = storableRequest();
      await insertRowWithoutHash(request);

      await repository.create(request);

      await expect(dbRepository.count()).resolves.toBe(2);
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

    it.each([
      ['plaintext', null],
      ['encrypted', faker.string.hexadecimal({ length: 64 })],
    ])(
      'should reject a second %s row for the same transaction and root',
      async (_, safeAddressIndex) => {
        const request = storableRequest();
        const hashIndex = safeAddressIndex && randomHash();
        const insert = (): Promise<unknown> =>
          postgresDatabaseService
            .getDataSource()
            .query(
              `INSERT INTO "policy_configuration_requests" ("space_id", "chain_id", "safe_address", "safe_address_index", "safe_tx_hash", "safe_tx_hash_index", "root", "configurations", "created_by") VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [
                request.spaceId,
                request.chainId,
                request.safeAddress,
                safeAddressIndex,
                request.safeTxHash,
                hashIndex,
                request.root,
                JSON.stringify(request.configurations),
                request.createdBy,
              ],
            );
        await insert();

        await expect(insert()).rejects.toThrow(
          'duplicate key value violates unique constraint',
        );
      },
    );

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

    it('should return a root requested by several transactions once, as its first request', async () => {
      const first = storableRequest();
      await repository.create(first);
      const other = storableRequest({ safeAddress: first.safeAddress });
      await repository.create(other);
      await repository.create({ ...first, safeTxHash: randomHash() });

      const stored = await repository.findBySafes({
        spaceId,
        safes: [{ chainId: first.chainId, address: first.safeAddress }],
      });

      const [firstRow] = await dbRepository.find({
        where: { root: first.root },
        order: { createdAt: 'ASC', id: 'ASC' },
      });
      expect(stored.map(({ root }) => root)).toStrictEqual([
        first.root,
        other.root,
      ]);
      expect(stored[0].createdAt).toEqual(firstRow.createdAt);
    });

    it('should return a root stored for two Safes and two chains once per Safe and chain', async () => {
      const request = storableRequest();
      const otherSafe = {
        ...request,
        safeAddress: getAddress(faker.finance.ethereumAddress()),
      };
      const otherChain = { ...request, chainId: '1' };
      for (const stored of [request, otherSafe, otherChain]) {
        await repository.create(stored);
      }

      const stored = await repository.findBySafes({
        spaceId,
        safes: [request, otherSafe, otherChain].map((stored) => ({
          chainId: stored.chainId,
          address: stored.safeAddress,
        })),
      });

      expect(
        stored.map(({ chainId, safeAddress, root }) => ({
          chainId,
          safeAddress,
          root,
        })),
      ).toStrictEqual(
        [request, otherSafe, otherChain].map((stored) => ({
          chainId: stored.chainId,
          safeAddress: stored.safeAddress,
          root: request.root,
        })),
      );
    });

    it('should return a request stored without a transaction hash', async () => {
      const request = storableRequest();
      await insertRowWithoutHash(request);

      await expect(
        repository.findBySafes({
          spaceId,
          safes: [{ chainId: request.chainId, address: request.safeAddress }],
        }),
      ).resolves.toStrictEqual([
        {
          chainId: request.chainId,
          safeAddress: request.safeAddress,
          root: request.root,
          configurations: request.configurations,
          createdAt: expect.any(Date),
        },
      ]);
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

    it('should return a root requested by several transactions once when encryption is enabled', async () => {
      const first = storableRequest();
      encryptionService.safeAddressIndex.mockReturnValue(
        faker.string.hexadecimal({ length: 64 }),
      );
      // A fresh ciphertext per row, as KMS returns one.
      encryptionService.encryptSafeAddress.mockImplementation(() =>
        Promise.resolve(`kms:v1:${faker.string.alphanumeric(32)}`),
      );
      encryptionService.encryptPolicyRequestSafeTxHash.mockImplementation(() =>
        Promise.resolve(`kms:v1:${faker.string.alphanumeric(32)}`),
      );
      encryptionService.policyRequestSafeTxHashIndex.mockImplementation(
        (safeTxHash) => safeTxHash,
      );
      await repository.create(first);
      await repository.create({ ...first, safeTxHash: randomHash() });

      const stored = await repository.findBySafes({
        spaceId,
        safes: [{ chainId: first.chainId, address: first.safeAddress }],
      });

      expect(stored.map(({ root }) => root)).toStrictEqual([first.root]);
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
    it('should count every request of the Space, across its Safes and transactions', async () => {
      const first = storableRequest();
      for (const request of [
        first,
        { ...first, safeTxHash: randomHash() },
        storableRequest(),
        storableRequest({ spaceId: await insertSpace() }),
      ]) {
        await repository.create(request);
      }

      await expect(repository.countBySpace(spaceId)).resolves.toBe(3);
    });

    it('should count nothing for a Space without requests', async () => {
      await expect(repository.countBySpace(await insertSpace())).resolves.toBe(
        0,
      );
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

    it('should return a root requested by several transactions once', async () => {
      const request = storableRequest();
      await repository.create(request);
      await repository.create({ ...request, safeTxHash: randomHash() });

      await expect(
        repository.findRootsBySafe({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
        }),
      ).resolves.toStrictEqual([request.root]);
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

  describe('exists', () => {
    it('should find a stored transaction and root, whatever the hash case', async () => {
      const request = storableRequest();
      await repository.create(request);

      await expect(
        repository.exists({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
          safeTxHash: `0x${request.safeTxHash.slice(2).toUpperCase()}`,
          root: request.root,
        }),
      ).resolves.toBe(true);
    });

    it('should not find another transaction of a stored root', async () => {
      const request = storableRequest();
      await repository.create(request);

      await expect(
        repository.exists({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
          safeTxHash: randomHash(),
          root: request.root,
        }),
      ).resolves.toBe(false);
    });

    it('should not find a stored transaction under another root', async () => {
      const request = storableRequest();
      await repository.create(request);

      await expect(
        repository.exists({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
          safeTxHash: request.safeTxHash,
          root: storableRequest().root,
        }),
      ).resolves.toBe(false);
    });

    it('should not find the transaction of the Safe in another Space', async () => {
      const request = storableRequest({ spaceId: await insertSpace() });
      await repository.create(request);

      await expect(
        repository.exists({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
          safeTxHash: request.safeTxHash,
          root: request.root,
        }),
      ).resolves.toBe(false);
    });

    it('should match the transaction by its blind index when encryption is enabled', async () => {
      const request = storableRequest();
      encryptionService.safeAddressIndex.mockReturnValue(
        faker.string.hexadecimal({ length: 64 }),
      );
      encryptionService.encryptSafeAddress.mockResolvedValue(
        `kms:v1:${faker.string.alphanumeric(32)}`,
      );
      encryptionService.encryptPolicyRequestSafeTxHash.mockResolvedValue(
        `kms:v1:${faker.string.alphanumeric(32)}`,
      );
      encryptionService.policyRequestSafeTxHashIndex.mockReturnValue(
        faker.string.hexadecimal({ length: 64 }),
      );
      await repository.create(request);

      await expect(
        repository.exists({
          spaceId,
          safe: { chainId: request.chainId, address: request.safeAddress },
          safeTxHash: request.safeTxHash,
          root: request.root,
        }),
      ).resolves.toBe(true);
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

    it('should return the first request of a root requested by several transactions', async () => {
      const request = storableRequest();
      // Stored first, requested later: only the order can put it second.
      await postgresDatabaseService
        .getDataSource()
        .query(
          `INSERT INTO "policy_configuration_requests" ("space_id", "chain_id", "safe_address", "safe_tx_hash", "root", "configurations", "created_by", "created_at") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            request.spaceId,
            request.chainId,
            request.safeAddress,
            randomHash(),
            request.root,
            JSON.stringify(request.configurations),
            request.createdBy,
            faker.date.future(),
          ],
        );
      await repository.create(request);

      const stored = await repository.findByRoot({
        spaceId,
        safe: { chainId: request.chainId, address: request.safeAddress },
        root: request.root,
      });

      const [firstRow] = await dbRepository.find({
        where: { root: request.root },
        order: { createdAt: 'ASC', id: 'ASC' },
      });
      expect(stored?.createdAt).toEqual(firstRow.createdAt);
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
    it('should delete every transaction of the given root', async () => {
      const request = storableRequest();
      await repository.create(request);
      await repository.create({ ...request, safeTxHash: randomHash() });
      await insertRowWithoutHash(request);

      await repository.delete({
        spaceId,
        safe: { chainId: request.chainId, address: request.safeAddress },
        root: request.root,
      });

      await expect(dbRepository.count()).resolves.toBe(0);
    });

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
