// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { ConfigService } from '@nestjs/config';
import { DataSource, EntityNotFoundError, In } from 'typeorm';
import type { MockedObject } from 'vitest';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { DB_MAX_SAFE_INTEGER } from '#/domain/common/constants';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import { getStringEnumKeys } from '#/domain/common/utils/enum';
import type { ILoggingService } from '#/logging/logging.interface';
import { SpaceSafe } from '#/modules/spaces/datasources/safes/entities/space-safes.entity.db';
import { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { createMockSpaceEncryptionService } from '#/modules/spaces/domain/__tests__/space-encryption.service.mock';
import { createMockSpaceAuditRepository } from '#/modules/spaces/domain/audit/__tests__/space-audit.repository.mock';
import { spaceSettingsBuilder } from '#/modules/spaces/domain/entities/__tests__/space-settings.builder';
import { ExperimentalFeatures } from '#/modules/spaces/domain/entities/experimental-feature.entity';
import { SpaceStatus } from '#/modules/spaces/domain/entities/space.entity';
import { DEFAULT_SPACE_CURRENCY } from '#/modules/spaces/domain/entities/space-settings.entity';
import { SpacesRepository } from '#/modules/spaces/domain/spaces.repository';
import { Member } from '#/modules/users/datasources/entities/member.entity.db';
import { User } from '#/modules/users/datasources/entities/users.entity.db';
import { UserStatus } from '#/modules/users/domain/entities/user.entity';
import { createMockMemberEncryptionService } from '#/modules/users/domain/members/__tests__/member-encryption.service.mock';
import { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

const mockLoggingService = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>;
const mockConfigurationService = vi.mocked({
  getOrThrow: vi.fn(),
} as MockedObject<IConfigurationService>);

const UserStatusKeys = getStringEnumKeys(UserStatus);
const SpaceStatusKeys = getStringEnumKeys(SpaceStatus);

describe('SpacesRepository', () => {
  let postgresDatabaseService: PostgresDatabaseService;
  let spacesRepository: SpacesRepository;
  const spaceAuditRepository = createMockSpaceAuditRepository();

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
    entities: [Member, Space, SpaceSafe, User, Wallet],
  });

  const dbUserRepo = dataSource.getRepository(User);
  const dbMembersRepository = dataSource.getRepository(Member);
  const dbSpacesRepository = dataSource.getRepository(Space);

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
    mockConfigurationService.getOrThrow.mockImplementation((key) => {
      if (key === 'spaces.maxSpaceCreationsPerUser') {
        return testConfiguration.spaces.maxSpaceCreationsPerUser;
      }
    });
    await migrator.migrate();
    spacesRepository = new SpacesRepository(
      postgresDatabaseService,
      mockConfigurationService,
      spaceAuditRepository,
      createMockSpaceEncryptionService(),
      createMockMemberEncryptionService(),
    );
  });

  afterEach(async () => {
    vi.resetAllMocks();

    // Delete in dependency order to avoid deadlocks.
    await dataSource
      .getRepository(Member)
      .createQueryBuilder()
      .delete()
      .execute();
    await dataSource
      .getRepository(Space)
      .createQueryBuilder()
      .delete()
      .execute();
    await dataSource
      .getRepository(Wallet)
      .createQueryBuilder()
      .delete()
      .execute();
    await dataSource
      .getRepository(User)
      .createQueryBuilder()
      .delete()
      .execute();
  });

  afterAll(async () => {
    await postgresDatabaseService.getDataSource().dropDatabase();
    await postgresDatabaseService.destroyDatabaseConnection();
  });

  // As the triggers are set on the database level, Jest's fake timers are not accurate
  describe('createdAt/updatedAt', () => {
    it('should set createdAt and updatedAt when creating a Space', async () => {
      const before = Date.now();

      const space = await dbSpacesRepository.insert({
        name: faker.word.noun(),
        status: 'ACTIVE',
      });

      const after = Date.now();

      const createdAt = space.generatedMaps[0].createdAt;
      const updatedAt = space.generatedMaps[0].updatedAt;

      if (!(createdAt instanceof Date && updatedAt instanceof Date)) {
        throw new Error('createdAt and/or updatedAt is not a Date');
      }

      expect(createdAt).toEqual(updatedAt);

      expect(createdAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(createdAt.getTime()).toBeLessThanOrEqual(after);

      expect(updatedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(updatedAt.getTime()).toBeLessThanOrEqual(after);
    });

    it('should update updatedAt when updating a Space', async () => {
      const prevSpace = await dbSpacesRepository.insert({
        name: faker.word.noun(),
        status: 'ACTIVE',
      });
      const spaceId = prevSpace.identifiers[0].id as User['id'];
      await dbSpacesRepository.update(spaceId, {
        name: faker.word.noun(),
      });
      const updatedSpace = await dbSpacesRepository.findOneOrFail({
        where: { id: spaceId },
      });

      const prevUpdatedAt = prevSpace.generatedMaps[0].updatedAt;

      if (!(prevUpdatedAt instanceof Date)) {
        throw new Error('prevUpdatedAt is not a Date');
      }

      expect(prevUpdatedAt.getTime()).toBeLessThanOrEqual(
        updatedSpace.updatedAt.getTime(),
      );
    });
  });

  describe('create', () => {
    it('should create a space with an ACTIVE ADMIN user', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const name = faker.word.noun();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];

      const space = await spacesRepository.create({
        userId,
        name: name,
        status: spaceStatus,
      });

      expect(space).toEqual({
        id: expect.any(Number),
        uuid: expect.any(String),
        name,
      });

      const dbMember = await dbMembersRepository.findOneOrFail({
        where: { user: { id: userId } },
        relations: {
          user: true,
          space: true,
        },
      });

      expect(dbMember).toEqual({
        id: expect.any(Number),
        role: 'ADMIN',
        status: 'ACTIVE',
        name: expect.any(String),
        alias: null,
        invitedBy: null,
        inviteExpiresAt: null,
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        user: {
          id: userId,
          email: null,
          emailIndex: null,
          extUserId: null,
          authUserId: null,
          status: userStatus,
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
        },
        space: {
          id: expect.any(Number),
          uuid: expect.any(String),
          name,
          status: spaceStatus,
          experimentalFeatures: [],
          settings: { currency: DEFAULT_SPACE_CURRENCY },
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
        },
      });
    });

    it('should fail if the MAX_SPACE_CREATIONS_PER_USER limit is reached', async () => {
      const config = vi.mocked({
        getOrThrow: vi.fn(),
      } as MockedObject<IConfigurationService>);
      config.getOrThrow.mockImplementation((key) => {
        if (key === 'spaces.maxSpaceCreationsPerUser') {
          return 1;
        }
      });
      const target = new SpacesRepository(
        postgresDatabaseService,
        config,
        createMockSpaceAuditRepository(),
        createMockSpaceEncryptionService(),
        createMockMemberEncryptionService(),
      );
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const name = faker.word.noun();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];

      await expect(
        target.create({
          userId,
          name: name,
          status: spaceStatus,
        }),
      ).resolves.toEqual({
        id: expect.any(Number),
        uuid: expect.any(String),
        name,
      });

      // maxSpaceCreationsPerUser = 1
      await expect(
        target.create({
          userId,
          name: name,
          status: spaceStatus,
        }),
      ).rejects.toThrow();
    });

    it('should not count OIDC-invited memberships toward the space creation limit', async () => {
      const config = vi.mocked({
        getOrThrow: vi.fn(),
      } as MockedObject<IConfigurationService>);
      config.getOrThrow.mockImplementation((key) => {
        if (key === 'spaces.maxSpaceCreationsPerUser') {
          return 1;
        }
      });
      const target = new SpacesRepository(
        postgresDatabaseService,
        config,
        createMockSpaceAuditRepository(),
        createMockSpaceEncryptionService(),
        createMockMemberEncryptionService(),
      );

      const invitee = await dbUserRepo.insert({ status: 'ACTIVE' });
      const inviteeId = invitee.identifiers[0].id as User['id'];

      const admin = await dbUserRepo.insert({ status: 'ACTIVE' });
      const adminId = admin.identifiers[0].id as User['id'];

      // Admin creates a space and invites the invitee (invitedBy = adminId)
      const space = await dbSpacesRepository.insert({
        name: nameBuilder(),
        status: 'ACTIVE',
      });
      await dbMembersRepository.insert({
        user: invitee.generatedMaps[0],
        space: space.generatedMaps[0],
        name: nameBuilder(),
        role: 'MEMBER',
        status: 'ACTIVE',
        invitedBy: adminId,
      });

      // Invitee should still be able to create their own space
      // (the invited membership should NOT count toward the limit)
      await expect(
        target.create({
          userId: inviteeId,
          name: nameBuilder(),
          status: 'ACTIVE',
        }),
      ).resolves.toEqual({
        id: expect.any(Number),
        uuid: expect.any(String),
        name: expect.any(String),
      });
    });

    it('should set the name of the space', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];

      const space = await spacesRepository.create({
        userId,
        name: spaceName,
        status: spaceStatus,
      });

      expect(space).toEqual({
        id: expect.any(Number),
        uuid: expect.any(String),
        name: spaceName,
      });

      const dbMember = await dbMembersRepository.findOneOrFail({
        where: { user: { id: userId } },
        relations: {
          user: true,
          space: true,
        },
      });

      expect(dbMember).toEqual({
        id: expect.any(Number),
        role: 'ADMIN',
        status: 'ACTIVE',
        name: `${spaceName} creator`,
        alias: null,
        invitedBy: null,
        inviteExpiresAt: null,
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        user: {
          id: userId,
          email: null,
          emailIndex: null,
          extUserId: null,
          authUserId: null,
          status: userStatus,
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
        },
        space: {
          id: expect.any(Number),
          uuid: expect.any(String),
          name: spaceName,
          status: spaceStatus,
          experimentalFeatures: [],
          settings: { currency: DEFAULT_SPACE_CURRENCY },
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
        },
      });
    });

    it('should throw if the user does not exist', async () => {
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const userId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        spacesRepository.create({
          userId,
          name: spaceName,
          status: spaceStatus,
        }),
      ).rejects.toThrow('Invalid enum key: undefined');
    });

    it('should not create any entries when an error occurs', async () => {
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const userId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await spacesRepository
        .create({
          userId,
          name: spaceName,
          status: spaceStatus,
        })
        .catch(() => {});

      await expect(dbUserRepo.find()).resolves.toEqual([]);
      await expect(dbMembersRepository.find()).resolves.toEqual([]);
      await expect(dbSpacesRepository.find()).resolves.toEqual([]);
    });
  });

  describe('findOneOrFail', () => {
    it('should find a space', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const name = faker.word.noun();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];
      const space = await spacesRepository.create({
        userId,
        name: name,
        status: spaceStatus,
      });
      const spaceId = await spacesRepository.findIdByUuid(space.uuid);

      await expect(
        spacesRepository.findOneOrFail({ where: { id: spaceId } }),
      ).resolves.toEqual({
        id: spaceId,
        uuid: space.uuid,
        name,
        status: spaceStatus,
        experimentalFeatures: [],
        settings: { currency: DEFAULT_SPACE_CURRENCY },
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
      });
    });

    it('should drop stored experimental features that no longer exist', async () => {
      const feature = faker.helpers.arrayElement(ExperimentalFeatures);
      const stale = faker.string.alpha(8);
      const user = await dbUserRepo.insert({
        status: faker.helpers.arrayElement(UserStatusKeys),
      });
      const space = await spacesRepository.create({
        userId: user.identifiers[0].id as User['id'],
        name: faker.word.noun(),
        status: faker.helpers.arrayElement(SpaceStatusKeys),
      });
      const spaceId = await spacesRepository.findIdByUuid(space.uuid);
      await dataSource.query(
        'UPDATE spaces SET experimental_features = $1 WHERE id = $2',
        [JSON.stringify([stale, feature]), spaceId],
      );

      const found = await spacesRepository.findOneOrFail({
        where: { id: spaceId },
      });

      expect(found.experimentalFeatures).toStrictEqual([feature]);
    });

    it('should throw an error if the space does not exist', async () => {
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        spacesRepository.findOneOrFail({ where: { id: spaceId } }),
      ).rejects.toThrow('Workspace not found.');
    });
  });

  describe('findIdByUuid', () => {
    it('should resolve a UUID to its numeric id', async () => {
      const user = await dbUserRepo.insert({
        status: faker.helpers.arrayElement(UserStatusKeys),
      });
      const userId = user.identifiers[0].id as User['id'];
      const space = await spacesRepository.create({
        userId,
        name: faker.word.noun(),
        status: faker.helpers.arrayElement(SpaceStatusKeys),
      });

      await expect(spacesRepository.findIdByUuid(space.uuid)).resolves.toEqual(
        expect.any(Number),
      );
    });

    it('should throw if no space has the UUID', async () => {
      await expect(spacesRepository.findIdByUuid(fakeUuid())).rejects.toThrow(
        'Workspace not found.',
      );
    });
  });

  describe('findOne', () => {
    it('should find a space', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const name = faker.word.noun();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];
      const space = await spacesRepository.create({
        userId,
        name: name,
        status: spaceStatus,
      });
      const spaceId = await spacesRepository.findIdByUuid(space.uuid);

      await expect(
        spacesRepository.findOne({ where: { id: spaceId } }),
      ).resolves.toEqual({
        id: spaceId,
        uuid: space.uuid,
        name,
        status: spaceStatus,
        experimentalFeatures: [],
        settings: { currency: DEFAULT_SPACE_CURRENCY },
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        members: undefined,
        safes: undefined,
      });
    });

    it('should return null if the space does not exist', async () => {
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        spacesRepository.findOne({ where: { id: spaceId } }),
      ).resolves.toBeNull();
    });
  });

  describe('findOrFail', () => {
    it('should find spaces', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName1 = nameBuilder();
      const spaceStatus1 = faker.helpers.arrayElement(SpaceStatusKeys);
      const spaceName2 = nameBuilder();
      const spaceStatus2 = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];
      const space1 = await spacesRepository.create({
        userId,
        name: spaceName1,
        status: spaceStatus1,
      });
      const space2 = await spacesRepository.create({
        userId,
        name: spaceName2,
        status: spaceStatus2,
      });
      const space1Id = await spacesRepository.findIdByUuid(space1.uuid);
      const space2Id = await spacesRepository.findIdByUuid(space2.uuid);

      await expect(
        spacesRepository.findOrFail({
          where: { id: In([space1Id, space2Id]) },
        }),
      ).resolves.toEqual([
        {
          id: space1Id,
          uuid: space1.uuid,
          name: spaceName1,
          status: spaceStatus1,
          experimentalFeatures: [],
          settings: { currency: DEFAULT_SPACE_CURRENCY },
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
          members: undefined,
          safes: undefined,
        },
        {
          id: space2Id,
          uuid: space2.uuid,
          name: spaceName2,
          status: spaceStatus2,
          experimentalFeatures: [],
          settings: { currency: DEFAULT_SPACE_CURRENCY },
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
          members: undefined,
          safes: undefined,
        },
      ]);
    });

    it('should throw an error if spaces do not exist', async () => {
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        spacesRepository.findOrFail({ where: { id: spaceId } }),
      ).rejects.toThrow('Workspaces not found.');
    });
  });

  describe('find', () => {
    it('should find spaces', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName1 = nameBuilder();
      const spaceStatus1 = faker.helpers.arrayElement(SpaceStatusKeys);
      const spaceName2 = nameBuilder();
      const spaceStatus2 = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];
      const space1 = await spacesRepository.create({
        userId,
        name: spaceName1,
        status: spaceStatus1,
      });
      const space2 = await spacesRepository.create({
        userId,
        name: spaceName2,
        status: spaceStatus2,
      });
      const space1Id = await spacesRepository.findIdByUuid(space1.uuid);
      const space2Id = await spacesRepository.findIdByUuid(space2.uuid);

      await expect(
        spacesRepository.find({
          where: {
            id: In([space1Id, space2Id]),
          },
        }),
      ).resolves.toEqual([
        {
          id: space1Id,
          uuid: space1.uuid,
          name: spaceName1,
          status: spaceStatus1,
          experimentalFeatures: [],
          settings: { currency: DEFAULT_SPACE_CURRENCY },
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
          members: undefined,
          safes: undefined,
        },
        {
          id: space2Id,
          uuid: space2.uuid,
          name: spaceName2,
          status: spaceStatus2,
          experimentalFeatures: [],
          settings: { currency: DEFAULT_SPACE_CURRENCY },
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
          members: undefined,
          safes: undefined,
        },
      ]);
    });

    it('should return an empty array if spaces do not exist', async () => {
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        spacesRepository.find({ where: { id: spaceId } }),
      ).resolves.toEqual([]);
    });
  });

  describe('findOneByUserId', () => {
    it('should find a space by user id', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];
      const space = await spacesRepository.create({
        userId,
        name: spaceName,
        status: spaceStatus,
      });

      const spaceId = await spacesRepository.findIdByUuid(space.uuid);

      await expect(
        spacesRepository.findOneByUserIdOrFail({
          userId,
        }),
      ).resolves.toEqual({
        id: spaceId,
        uuid: space.uuid,
        name: spaceName,
        status: spaceStatus,
        experimentalFeatures: [],
        settings: { currency: DEFAULT_SPACE_CURRENCY },
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        members: undefined,
        safes: undefined,
      });
    });

    it('should throw an error if the space does not exist', async () => {
      const userId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        spacesRepository.findOneByUserIdOrFail({ userId }),
      ).rejects.toThrow(`Workspace not found. UserId = ${userId}`);
    });
  });

  describe('findOneByUserId', () => {
    it('should find a space by user id', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];
      const space = await spacesRepository.create({
        userId,
        name: spaceName,
        status: spaceStatus,
      });

      const spaceId = await spacesRepository.findIdByUuid(space.uuid);

      await expect(
        spacesRepository.findOneByUserId({
          userId,
        }),
      ).resolves.toEqual({
        id: spaceId,
        uuid: space.uuid,
        name: spaceName,
        status: spaceStatus,
        experimentalFeatures: [],
        settings: { currency: DEFAULT_SPACE_CURRENCY },
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        members: undefined,
        safes: undefined,
      });
    });

    it('should return null if the space does not exist', async () => {
      const userId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        spacesRepository.findOneByUserId({ userId }),
      ).resolves.toBeNull();
    });
  });

  describe('update', () => {
    it('should update a space', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];
      const space = await spacesRepository.create({
        userId,
        name: spaceName,
        status: spaceStatus,
      });

      const spaceId = await spacesRepository.findIdByUuid(space.uuid);

      const newName = faker.word.noun();
      const newStatus = faker.helpers.arrayElement(SpaceStatusKeys);

      await spacesRepository.update({
        id: spaceId,
        updatePayload: { name: newName, status: newStatus },
        actorUserId: userId,
      });

      const dbSpace = await dbSpacesRepository.findOneOrFail({
        where: { id: spaceId },
      });

      expect(dbSpace).toEqual({
        id: spaceId,
        uuid: space.uuid,
        name: newName,
        status: newStatus,
        experimentalFeatures: [],
        settings: { currency: DEFAULT_SPACE_CURRENCY },
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        members: undefined,
        safes: undefined,
      });
    });
  });

  describe('delete', () => {
    it('should delete a space', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const userId = user.identifiers[0].id as User['id'];
      const space = await spacesRepository.create({
        userId,
        name: spaceName,
        status: spaceStatus,
      });

      const spaceId = await spacesRepository.findIdByUuid(space.uuid);

      await spacesRepository.delete({ id: spaceId, actorUserId: userId });

      await expect(
        dbSpacesRepository.findOneOrFail({ where: { id: spaceId } }),
      ).rejects.toBeInstanceOf(EntityNotFoundError);
    });
  });

  describe('settings', () => {
    const createSpace = async (): Promise<{
      spaceId: Space['id'];
      userId: User['id'];
    }> => {
      const user = await dbUserRepo.insert({
        status: faker.helpers.arrayElement(UserStatusKeys),
      });
      const userId = user.identifiers[0].id as User['id'];
      const space = await spacesRepository.create({
        userId,
        name: nameBuilder(),
        status: faker.helpers.arrayElement(SpaceStatusKeys),
      });
      return {
        spaceId: await spacesRepository.findIdByUuid(space.uuid),
        userId,
      };
    };

    const readStoredSettings = async (
      spaceId: Space['id'],
    ): Promise<unknown> => {
      const [row] = await dataSource.query(
        'SELECT settings FROM spaces WHERE id = $1',
        [spaceId],
      );
      return row.settings;
    };

    it('defaults the currency to USD without a stored value', async () => {
      const { spaceId } = await createSpace();

      await expect(readStoredSettings(spaceId)).resolves.toStrictEqual({});
      await expect(
        spacesRepository.findSettingsById(spaceId),
      ).resolves.toStrictEqual({ currency: DEFAULT_SPACE_CURRENCY });
    });

    it('stores and returns a new currency', async () => {
      const { spaceId, userId } = await createSpace();

      const settings = spaceSettingsBuilder().build();

      const result = await spacesRepository.updateSettings({
        id: spaceId,
        settings,
        actorUserId: userId,
      });

      expect(result).toStrictEqual(settings);
      await expect(
        spacesRepository.findSettingsById(spaceId),
      ).resolves.toStrictEqual(settings);
    });

    it('merges into the stored settings and keeps keys it does not send', async () => {
      const { spaceId, userId } = await createSpace();
      const otherKey = faker.string.alpha({ length: 8, casing: 'lower' });
      const otherValue = faker.word.noun();
      await dataSource.query('UPDATE spaces SET settings = $1 WHERE id = $2', [
        JSON.stringify({
          ...spaceSettingsBuilder().build(),
          [otherKey]: otherValue,
        }),
        spaceId,
      ]);
      const settings = spaceSettingsBuilder().build();

      await spacesRepository.updateSettings({
        id: spaceId,
        settings,
        actorUserId: userId,
      });

      await expect(readStoredSettings(spaceId)).resolves.toStrictEqual({
        ...settings,
        [otherKey]: otherValue,
      });
    });

    it('keeps the currency when the update does not send it', async () => {
      const { spaceId, userId } = await createSpace();
      const settings = spaceSettingsBuilder().build();
      await spacesRepository.updateSettings({
        id: spaceId,
        settings,
        actorUserId: userId,
      });

      const result = await spacesRepository.updateSettings({
        id: spaceId,
        settings: {},
        actorUserId: userId,
      });

      expect(result).toStrictEqual(settings);
    });

    it('records the changed currency as SPACE_UPDATED with the admin as actor', async () => {
      const { spaceId, userId } = await createSpace();
      spaceAuditRepository.record.mockClear();
      const settings = spaceSettingsBuilder().build();

      await spacesRepository.updateSettings({
        id: spaceId,
        settings,
        actorUserId: userId,
      });

      expect(spaceAuditRepository.record).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.objectContaining({
          spaceId,
          eventType: 'SPACE_UPDATED',
          actorUserId: userId,
          payload: {
            old: { currency: DEFAULT_SPACE_CURRENCY },
            new: settings,
          },
        }),
      );
    });

    it('records no audit event when the currency does not change', async () => {
      const { spaceId, userId } = await createSpace();
      spaceAuditRepository.record.mockClear();

      await spacesRepository.updateSettings({
        id: spaceId,
        settings: { currency: DEFAULT_SPACE_CURRENCY },
        actorUserId: userId,
      });

      expect(spaceAuditRepository.record).not.toHaveBeenCalled();
    });

    it('rolls back the change when the audit event cannot be written', async () => {
      const { spaceId, userId } = await createSpace();
      const auditError = new Error(faker.lorem.sentence());
      spaceAuditRepository.record.mockRejectedValueOnce(auditError);

      await expect(
        spacesRepository.updateSettings({
          id: spaceId,
          settings: spaceSettingsBuilder().build(),
          actorUserId: userId,
        }),
      ).rejects.toThrow(auditError);

      await expect(readStoredSettings(spaceId)).resolves.toStrictEqual({});
    });

    it('throws if the space does not exist', async () => {
      await expect(
        spacesRepository.updateSettings({
          id: faker.number.int({ min: 1, max: DB_MAX_SAFE_INTEGER }),
          settings: spaceSettingsBuilder().build(),
          actorUserId: faker.number.int({ min: 1, max: DB_MAX_SAFE_INTEGER }),
        }),
      ).rejects.toThrow('Workspace not found.');
    });
  });
});
