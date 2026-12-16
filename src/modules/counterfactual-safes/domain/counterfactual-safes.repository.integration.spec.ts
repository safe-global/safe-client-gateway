// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import { DataSource } from 'typeorm';
import { type Address, getAddress, type Hex, zeroAddress } from 'viem';
import type { MockedObject } from 'vitest';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { UniqueConstraintError } from '#/datasources/errors/unique-constraint-error';
import type { ILoggingService } from '#/logging/logging.interface';
import { counterfactualSafeBuilder } from '#/modules/counterfactual-safes/datasources/entities/__tests__/counterfactual-safe.entity.db.builder';
import { CounterfactualSafe } from '#/modules/counterfactual-safes/datasources/entities/counterfactual-safe.entity.db';
import { CounterfactualSafeUser } from '#/modules/counterfactual-safes/datasources/entities/counterfactual-safe-user.entity.db';
import { CounterfactualSafesRepository } from '#/modules/counterfactual-safes/domain/counterfactual-safes.repository';
import { SpaceSafe } from '#/modules/spaces/datasources/safes/entities/space-safes.entity.db';
import { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { Member } from '#/modules/users/datasources/entities/member.entity.db';
import { User } from '#/modules/users/datasources/entities/users.entity.db';
import { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';

const mockLoggingService = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>;

function buildCounterfactualSafePayload(): Pick<
  CounterfactualSafe,
  | 'chainId'
  | 'address'
  | 'factoryAddress'
  | 'masterCopy'
  | 'saltNonce'
  | 'safeVersion'
  | 'threshold'
  | 'owners'
  | 'fallbackHandler'
  | 'setupTo'
  | 'setupData'
  | 'paymentToken'
  | 'payment'
  | 'paymentReceiver'
> {
  const cfSafe = counterfactualSafeBuilder().build();
  return {
    chainId: cfSafe.chainId,
    address: cfSafe.address,
    factoryAddress: cfSafe.factoryAddress,
    masterCopy: cfSafe.masterCopy,
    saltNonce: cfSafe.saltNonce,
    safeVersion: cfSafe.safeVersion,
    threshold: cfSafe.threshold,
    owners: cfSafe.owners,
    fallbackHandler: cfSafe.fallbackHandler,
    setupTo: cfSafe.setupTo,
    setupData: cfSafe.setupData,
    paymentToken: cfSafe.paymentToken,
    payment: cfSafe.payment,
    paymentReceiver: cfSafe.paymentReceiver,
  };
}

type CounterfactualSafePayload = ReturnType<
  typeof buildCounterfactualSafePayload
>;

describe('CounterfactualSafesRepository', () => {
  let postgresDatabaseService: PostgresDatabaseService;
  let counterfactualSafesRepo: CounterfactualSafesRepository;
  let dbUserRepo: Repository<User>;
  let dbWalletRepo: Repository<Wallet>;
  let dbCounterfactualSafeRepo: Repository<CounterfactualSafe>;
  let dbCounterfactualSafeUserRepo: Repository<CounterfactualSafeUser>;

  const testDatabaseName = faker.string.alpha({
    length: 10,
    casing: 'lower',
  });
  const testConfiguration = configuration();

  const dataSource = new DataSource({
    ...postgresConfig({
      ...testConfiguration.db.connection.postgres,
      type: 'postgres',
      database: testDatabaseName,
    }),
    migrationsTableName: testConfiguration.db.orm.migrationsTableName,
    entities: [
      CounterfactualSafe,
      CounterfactualSafeUser,
      Member,
      Space,
      SpaceSafe,
      User,
      Wallet,
    ],
  });

  beforeAll(async () => {
    // Create database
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

    // Create database connection
    postgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      dataSource,
    );
    await postgresDatabaseService.initializeDatabaseConnection();

    // Migrate database
    const mockConfigService = {
      getOrThrow: vi.fn().mockImplementation((key: string) => {
        if (key === 'db.migrator.numberOfRetries') {
          return testConfiguration.db.migrator.numberOfRetries;
        }
        if (key === 'db.migrator.retryAfterMs') {
          return testConfiguration.db.migrator.retryAfterMs;
        }
      }),
    } as MockedObject<ConfigService>;
    const migrator = new DatabaseMigrator(
      mockLoggingService,
      postgresDatabaseService,
      mockConfigService,
    );
    await migrator.migrate();

    counterfactualSafesRepo = new CounterfactualSafesRepository(
      postgresDatabaseService,
    );

    dbUserRepo = dataSource.getRepository(User);
    dbWalletRepo = dataSource.getRepository(Wallet);
    dbCounterfactualSafeRepo = dataSource.getRepository(CounterfactualSafe);
    dbCounterfactualSafeUserRepo = dataSource.getRepository(
      CounterfactualSafeUser,
    );
  });

  afterEach(async () => {
    vi.resetAllMocks();

    // Delete in dependency order. No .where() is intentional: these clear
    // every row to reset state between tests, and TypeORM rejects a
    // WHERE clause that renders as an unfiltered '1=1' as a likely mistake.
    await dbCounterfactualSafeUserRepo.createQueryBuilder().delete().execute();
    await dbCounterfactualSafeRepo.createQueryBuilder().delete().execute();
    await dbWalletRepo.createQueryBuilder().delete().execute();
    await dbUserRepo.createQueryBuilder().delete().execute();
  });

  afterAll(async () => {
    await postgresDatabaseService.getDataSource().dropDatabase();
    await postgresDatabaseService.destroyDatabaseConnection();
  });

  describe('createdAt/updatedAt', () => {
    it('should set createdAt and updatedAt when creating a CounterfactualSafe', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();
      const before = Date.now();

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });

      const after = Date.now();

      const saved = await dbCounterfactualSafeRepo.findOneOrFail({
        where: { chainId: payload.chainId, address: payload.address },
      });

      expect(saved.createdAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(saved.createdAt.getTime()).toBeLessThanOrEqual(after);
      expect(saved.updatedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(saved.updatedAt.getTime()).toBeLessThanOrEqual(after);
    });
  });

  describe('create', () => {
    it('should create a single CounterfactualSafe', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });

      const saved = await dbCounterfactualSafeRepo.findOneOrFail({
        where: { chainId: payload.chainId, address: payload.address },
        relations: { creator: true },
      });

      expect(saved).toMatchObject({
        id: expect.any(Number),
        chainId: payload.chainId,
        address: payload.address,
        factoryAddress: payload.factoryAddress,
        masterCopy: payload.masterCopy,
        saltNonce: payload.saltNonce,
        safeVersion: payload.safeVersion,
        threshold: payload.threshold,
        owners: payload.owners,
        fallbackHandler: payload.fallbackHandler,
        setupTo: payload.setupTo,
        setupData: payload.setupData,
        paymentToken: payload.paymentToken,
        payment: payload.payment,
        paymentReceiver: payload.paymentReceiver,
        creator: expect.objectContaining({ id: userId }),
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
      });
    });

    it('should create multiple CounterfactualSafes', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload1 = buildCounterfactualSafePayload();
      const payload2 = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload1, payload2],
      });

      const all = await dbCounterfactualSafeRepo.find();
      expect(all).toHaveLength(2);
    });

    it('should create with null creatorId', async () => {
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: null,
        payload: [payload],
      });

      const saved = await dbCounterfactualSafeRepo.findOneOrFail({
        where: { chainId: payload.chainId, address: payload.address },
      });

      expect(saved.chainId).toBe(payload.chainId);
      expect(saved.address).toBe(payload.address);
    });

    it('should create with nullable address fields set to null', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = {
        ...buildCounterfactualSafePayload(),
        fallbackHandler: null,
        setupTo: null,
        paymentToken: null,
        payment: null,
        paymentReceiver: null,
      };

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });

      const saved = await dbCounterfactualSafeRepo.findOneOrFail({
        where: { chainId: payload.chainId, address: payload.address },
      });

      expect(saved.fallbackHandler).toBeNull();
      expect(saved.setupTo).toBeNull();
      expect(saved.paymentToken).toBeNull();
      expect(saved.payment).toBeNull();
      expect(saved.paymentReceiver).toBeNull();
    });

    it('should be idempotent when the same user re-submits identical init params', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });
      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });

      const all = await dbCounterfactualSafeRepo.find();
      expect(all).toHaveLength(1);

      const associations = await dbCounterfactualSafeUserRepo.find();
      expect(associations).toHaveLength(1);
    });

    it('should share the canonical row and create a second association when another user submits identical init params', async () => {
      const user1 = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId1 = user1.identifiers[0].id as User['id'];
      const user2 = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId2 = user2.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId1,
        payload: [payload],
      });
      await counterfactualSafesRepo.create({
        creatorId: userId2,
        payload: [payload],
      });

      const all = await dbCounterfactualSafeRepo.find({
        relations: { creator: true },
      });
      expect(all).toHaveLength(1);
      expect(all[0].creator?.id).toBe(userId1);

      const associations = await dbCounterfactualSafeUserRepo.find({
        relations: { user: true },
      });
      expect(associations).toHaveLength(2);
      expect(associations.map((a) => a.user.id).sort()).toEqual(
        [userId1, userId2].sort(),
      );
    });

    it.each([
      {
        field: 'the threshold',
        change: (payload: CounterfactualSafePayload) => ({
          threshold: payload.threshold + 1,
        }),
      },
      {
        field: 'a non-zero payment token',
        change: () => ({
          paymentToken: getAddress(faker.finance.ethereumAddress()),
        }),
      },
      {
        field: 'a non-zero payment',
        change: () => ({
          payment: faker.string.numeric({
            length: 3,
            allowLeadingZeros: false,
          }),
        }),
      },
    ])(
      'should throw UniqueConstraintError when (chainId, address) collides with $field',
      async ({ change }) => {
        const user1 = await dbUserRepo.insert({ status: 'ACTIVE' });
        const userId1 = user1.identifiers[0].id as User['id'];
        const user2 = await dbUserRepo.insert({ status: 'ACTIVE' });
        const userId2 = user2.identifiers[0].id as User['id'];
        const payload = {
          ...buildCounterfactualSafePayload(),
          paymentToken: null,
          payment: null,
        };

        await counterfactualSafesRepo.create({
          creatorId: userId1,
          payload: [payload],
        });

        await expect(
          counterfactualSafesRepo.create({
            creatorId: userId2,
            payload: [{ ...payload, ...change(payload) }],
          }),
        ).rejects.toThrow(UniqueConstraintError);
      },
    );

    // Clients encode an omitted address as the zero address and an omitted
    // payment as 0 in the Safe setup call, so both forms predict the same address.
    it.each([
      {
        name: 'stored omitted and submitted as zero',
        stored: {
          fallbackHandler: null,
          setupTo: null,
          paymentToken: null,
          payment: null,
          paymentReceiver: null,
        },
        submitted: {
          fallbackHandler: zeroAddress,
          setupTo: zeroAddress,
          paymentToken: zeroAddress,
          payment: '0',
          paymentReceiver: zeroAddress,
        },
      },
      {
        name: 'stored as zero and submitted omitted',
        stored: {
          fallbackHandler: zeroAddress,
          setupTo: zeroAddress,
          paymentToken: zeroAddress,
          payment: '0',
          paymentReceiver: zeroAddress,
        },
        submitted: {
          fallbackHandler: null,
          setupTo: null,
          paymentToken: null,
          payment: null,
          paymentReceiver: null,
        },
      },
    ])(
      'should share the canonical row when the optional setup fields are $name',
      async ({ stored, submitted }) => {
        const user1 = await dbUserRepo.insert({ status: 'ACTIVE' });
        const userId1 = user1.identifiers[0].id as User['id'];
        const user2 = await dbUserRepo.insert({ status: 'ACTIVE' });
        const userId2 = user2.identifiers[0].id as User['id'];
        const payload = buildCounterfactualSafePayload();

        await counterfactualSafesRepo.create({
          creatorId: userId1,
          payload: [{ ...payload, ...stored }],
        });
        await counterfactualSafesRepo.create({
          creatorId: userId2,
          payload: [{ ...payload, ...submitted }],
        });

        const all = await dbCounterfactualSafeRepo.find();
        expect(all).toHaveLength(1);
        expect(all[0]).toMatchObject(stored);

        const associations = await dbCounterfactualSafeUserRepo.find({
          relations: { user: true },
        });
        expect(associations.map((a) => a.user.id).sort()).toEqual(
          [userId1, userId2].sort(),
        );
      },
    );

    it('should share the canonical row when the setup data differs only in letter case', async () => {
      const user1 = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId1 = user1.identifiers[0].id as User['id'];
      const user2 = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId2 = user2.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();
      const setupData: Hex = `0x${payload.setupData.slice(2).toLowerCase()}`;

      await counterfactualSafesRepo.create({
        creatorId: userId1,
        payload: [{ ...payload, setupData }],
      });
      await counterfactualSafesRepo.create({
        creatorId: userId2,
        payload: [
          { ...payload, setupData: `0x${setupData.slice(2).toUpperCase()}` },
        ],
      });

      const all = await dbCounterfactualSafeRepo.find();
      expect(all).toHaveLength(1);
      expect(all[0].setupData).toBe(setupData);

      const associations = await dbCounterfactualSafeUserRepo.find({
        relations: { user: true },
      });
      expect(associations.map((a) => a.user.id).sort()).toEqual(
        [userId1, userId2].sort(),
      );
    });
  });

  describe('findByUserId', () => {
    it('should return counterfactual safes for a user', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });

      const found = await counterfactualSafesRepo.findByUserId({ userId });

      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        chainId: payload.chainId,
        address: payload.address,
      });
    });

    it('should return empty array for a user with no associations', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];

      const found = await counterfactualSafesRepo.findByUserId({ userId });

      expect(found).toEqual([]);
    });

    it('should return a safe shared by another user once the second user associates', async () => {
      const user1 = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId1 = user1.identifiers[0].id as User['id'];
      const user2 = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId2 = user2.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId1,
        payload: [payload],
      });

      expect(
        await counterfactualSafesRepo.findByUserId({ userId: userId2 }),
      ).toEqual([]);

      await counterfactualSafesRepo.create({
        creatorId: userId2,
        payload: [payload],
      });

      const found = await counterfactualSafesRepo.findByUserId({
        userId: userId2,
      });
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        chainId: payload.chainId,
        address: payload.address,
      });
    });
  });

  describe('findOrFail', () => {
    it('should return counterfactual safes matching the query', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });

      const found = await counterfactualSafesRepo.findOrFail({
        where: { creator: { id: userId } },
      });

      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        chainId: payload.chainId,
        address: payload.address,
      });
    });

    it('should throw NotFoundException if none found', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];

      await expect(
        counterfactualSafesRepo.findOrFail({
          where: { creator: { id: userId } },
        }),
      ).rejects.toThrow(
        new NotFoundException('Counterfactual Safe not found.'),
      );
    });
  });

  describe('find', () => {
    it('should return counterfactual safes matching the query', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload1 = buildCounterfactualSafePayload();
      const payload2 = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload1, payload2],
      });

      const found = await counterfactualSafesRepo.find({
        where: { creator: { id: userId } },
      });

      expect(found).toHaveLength(2);
    });

    it('should return empty array if none found', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];

      const found = await counterfactualSafesRepo.find({
        where: { creator: { id: userId } },
      });

      expect(found).toEqual([]);
    });
  });

  describe('delete', () => {
    it('should remove the user association but keep the canonical row for audit trail', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });

      await counterfactualSafesRepo.delete({
        userId,
        payload: [{ chainId: payload.chainId, address: payload.address }],
      });

      const associations = await dbCounterfactualSafeUserRepo.find();
      expect(associations).toHaveLength(0);
      // Canonical row is intentionally kept (audit trail); only the association is removed.
      const remaining = await dbCounterfactualSafeRepo.find();
      expect(remaining).toHaveLength(1);
    });

    it('should remove only the requesting user association when the safe is shared', async () => {
      const user1 = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId1 = user1.identifiers[0].id as User['id'];
      const user2 = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId2 = user2.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId1,
        payload: [payload],
      });
      await counterfactualSafesRepo.create({
        creatorId: userId2,
        payload: [payload],
      });

      await counterfactualSafesRepo.delete({
        userId: userId2,
        payload: [{ chainId: payload.chainId, address: payload.address }],
      });

      const associations = await dbCounterfactualSafeUserRepo.find({
        relations: { user: true },
      });
      expect(associations).toHaveLength(1);
      expect(associations[0].user.id).toBe(userId1);

      const remaining = await dbCounterfactualSafeRepo.find();
      expect(remaining).toHaveLength(1);
    });

    it('should delete multiple associations', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload1 = buildCounterfactualSafePayload();
      const payload2 = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload1, payload2],
      });

      await counterfactualSafesRepo.delete({
        userId,
        payload: [
          { chainId: payload1.chainId, address: payload1.address },
          { chainId: payload2.chainId, address: payload2.address },
        ],
      });

      const associations = await dbCounterfactualSafeUserRepo.find();
      expect(associations).toHaveLength(0);
    });

    it('should throw NotFoundException if the counterfactual safe does not exist', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];

      await expect(
        counterfactualSafesRepo.delete({
          userId,
          payload: [
            {
              chainId: faker.string.numeric(),
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        }),
      ).rejects.toThrow(
        new NotFoundException('Counterfactual Safe not found.'),
      );
    });

    it('should throw NotFoundException if user is not associated with the safe', async () => {
      const user1 = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId1 = user1.identifiers[0].id as User['id'];
      const user2 = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId2 = user2.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId1,
        payload: [payload],
      });

      await expect(
        counterfactualSafesRepo.delete({
          userId: userId2,
          payload: [{ chainId: payload.chainId, address: payload.address }],
        }),
      ).rejects.toThrow(
        new NotFoundException('Counterfactual Safe not found.'),
      );

      // The canonical row and user1's association should still exist.
      const associations = await dbCounterfactualSafeUserRepo.find();
      expect(associations).toHaveLength(1);
    });

    it('should throw BadRequestException if found count does not match payload count', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });

      await expect(
        counterfactualSafesRepo.delete({
          userId,
          payload: [
            { chainId: payload.chainId, address: payload.address },
            {
              chainId: faker.string.numeric(),
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('markAsDeployed', () => {
    it('should set deployedAt and keep the row and its user associations', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();
      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });

      const isMarked = await counterfactualSafesRepo.markAsDeployed({
        chainId: payload.chainId,
        address: payload.address,
      });

      expect(isMarked).toBe(true);
      const [row] = await dbCounterfactualSafeRepo.find();
      expect(row.deployedAt).toBeInstanceOf(Date);
      await expect(dbCounterfactualSafeUserRepo.find()).resolves.toHaveLength(
        1,
      );
    });

    it('should leave a deployed Safe out of findByUserId', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const deployed = buildCounterfactualSafePayload();
      const undeployed = buildCounterfactualSafePayload();
      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [deployed, undeployed],
      });

      await counterfactualSafesRepo.markAsDeployed({
        chainId: deployed.chainId,
        address: deployed.address,
      });

      const result = await counterfactualSafesRepo.findByUserId({ userId });
      expect(result.map((safe) => safe.address)).toEqual([undeployed.address]);
    });

    it('should keep the same address on another chain undeployed', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();
      const otherChainPayload = {
        ...payload,
        chainId: `${payload.chainId}${faker.string.numeric()}`,
      };
      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload, otherChainPayload],
      });

      await counterfactualSafesRepo.markAsDeployed({
        chainId: payload.chainId,
        address: payload.address,
      });

      const otherChainRow = await dbCounterfactualSafeRepo.findOneOrFail({
        where: { chainId: otherChainPayload.chainId },
      });
      expect(otherChainRow.deployedAt).toBeNull();
    });

    it('should keep the first deployedAt and return false when marked again', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const payload = buildCounterfactualSafePayload();
      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });
      const args = { chainId: payload.chainId, address: payload.address };
      await counterfactualSafesRepo.markAsDeployed(args);
      const [first] = await dbCounterfactualSafeRepo.find();

      const isMarked = await counterfactualSafesRepo.markAsDeployed(args);

      expect(isMarked).toBe(false);
      const [second] = await dbCounterfactualSafeRepo.find();
      expect(second.deployedAt).toEqual(first.deployedAt);
    });

    it('should return false if no counterfactual Safe matches', async () => {
      const payload = buildCounterfactualSafePayload();

      const isMarked = await counterfactualSafesRepo.markAsDeployed({
        chainId: payload.chainId,
        address: payload.address,
      });

      expect(isMarked).toBe(false);
    });
  });

  describe('address checksumming', () => {
    it('should store non-checksummed addresses as checksummed', async () => {
      const user = await dbUserRepo.insert({ status: 'ACTIVE' });
      const userId = user.identifiers[0].id as User['id'];
      const nonChecksummedAddress = faker.finance
        .ethereumAddress()
        .toLowerCase() as Address;
      const checksummedAddress = getAddress(nonChecksummedAddress);
      const payload = {
        ...buildCounterfactualSafePayload(),
        address: nonChecksummedAddress,
      };

      await counterfactualSafesRepo.create({
        creatorId: userId,
        payload: [payload],
      });

      const saved = await dbCounterfactualSafeRepo.findOneOrFail({
        where: { chainId: payload.chainId },
      });

      expect(saved.address).toEqual(checksummedAddress);
    });
  });
});
