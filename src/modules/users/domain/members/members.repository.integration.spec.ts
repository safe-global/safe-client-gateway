// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { ForbiddenException, GoneException, HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { DataSource, In } from 'typeorm';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { waitUntilBlockedBy } from '#/__tests__/util/wait-until-blocked-by';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { UniqueConstraintError } from '#/datasources/errors/unique-constraint-error';
import { DB_MAX_SAFE_INTEGER } from '#/domain/common/constants';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import { getStringEnumKeys } from '#/domain/common/utils/enum';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import {
  oidcAuthPayloadDtoBuilder,
  siweAuthPayloadDtoBuilder,
} from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { SpaceSafe } from '#/modules/spaces/datasources/safes/entities/space-safes.entity.db';
import { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { createMockSpaceEncryptionService } from '#/modules/spaces/domain/__tests__/space-encryption.service.mock';
import { createMockSpaceAuditRepository } from '#/modules/spaces/domain/audit/__tests__/space-audit.repository.mock';
import type { ISpaceAuditRepository } from '#/modules/spaces/domain/audit/space-audit.repository.interface';
import { SpaceStatus } from '#/modules/spaces/domain/entities/space.entity';
import { SpacesRepository } from '#/modules/spaces/domain/spaces.repository';
import {
  emailInviteUserDtoBuilder,
  walletInviteUserDtoBuilder,
} from '#/modules/spaces/routes/members/entities/__tests__/invite-user.dto.builder';
import { Member } from '#/modules/users/datasources/entities/member.entity.db';
import { User } from '#/modules/users/datasources/entities/users.entity.db';
import {
  createEncryptingMockUserEncryptionService,
  createMockUserEncryptionService,
} from '#/modules/users/domain/__tests__/user-encryption.service.mock';
import { createMockUserProvisioningRepository } from '#/modules/users/domain/__tests__/user-provisioning.repository.mock';
import type { Invitation } from '#/modules/users/domain/entities/invitation.entity';
import {
  InviteType,
  type InviteUserInput,
} from '#/modules/users/domain/entities/invite-user.entity';
import {
  MemberRole,
  MemberStatus,
} from '#/modules/users/domain/entities/member.entity';
import { UserStatus } from '#/modules/users/domain/entities/user.entity';
import { createMockMemberEncryptionService } from '#/modules/users/domain/members/__tests__/member-encryption.service.mock';
import { MembersRepository } from '#/modules/users/domain/members/members.repository';
import type { ExistingInvitePolicy } from '#/modules/users/domain/members/members.repository.interface';
import type { IUserProvisioningRepository } from '#/modules/users/domain/user-provisioning.repository.interface';
import { UsersRepository } from '#/modules/users/domain/users.repository';
import { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';
import { createMockWalletEncryptionService } from '#/modules/wallets/domain/__tests__/wallet-encryption.service.mock';
import { WalletsRepository } from '#/modules/wallets/domain/wallets.repository';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';
import {
  type EmailAddress,
  EmailAddressSchema,
} from '#/validation/entities/schemas/email-address.schema';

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
const MemberRoleKeys = getStringEnumKeys(MemberRole);
const MemberStatusKeys = getStringEnumKeys(MemberStatus);

describe('MembersRepository', () => {
  let postgresDatabaseService: PostgresDatabaseService;
  let membersRepository: MembersRepository;
  let spaceAuditRepository: MockedObject<ISpaceAuditRepository>;
  let userProvisioningRepository: MockedObject<IUserProvisioningRepository>;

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

  const dbWalletRepo = dataSource.getRepository(Wallet);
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
    await migrator.migrate();
    mockConfigurationService.getOrThrow.mockImplementation((key) => {
      if (key === 'spaces.maxSpaceCreationsPerUser') {
        return testConfiguration.spaces.maxSpaceCreationsPerUser;
      }
    });
    const walletsRepo = new WalletsRepository(
      postgresDatabaseService,
      createMockWalletEncryptionService(),
    );
    spaceAuditRepository = createMockSpaceAuditRepository();
    userProvisioningRepository = createMockUserProvisioningRepository();
    membersRepository = new MembersRepository(
      postgresDatabaseService,
      new UsersRepository(
        postgresDatabaseService,
        walletsRepo,
        createMockSpaceAuditRepository(),
        createMockUserEncryptionService(),
        createMockWalletEncryptionService(),
        createMockUserProvisioningRepository(),
        mockLoggingService,
      ),
      new SpacesRepository(
        postgresDatabaseService,
        mockConfigurationService,
        createMockSpaceAuditRepository(),
        createMockSpaceEncryptionService(),
        createMockMemberEncryptionService(),
      ),
      spaceAuditRepository,
      walletsRepo,
      createMockUserEncryptionService(),
      createMockWalletEncryptionService(),
      createMockMemberEncryptionService(),
      mockLoggingService,
      userProvisioningRepository,
    );
  });

  afterEach(async () => {
    vi.resetAllMocks();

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
    it('should set createdAt and updatedAt when creating a member', async () => {
      const before = Date.now();

      const dbUserRepo = dataSource.getRepository(User);
      const dbSpacesRepository = dataSource.getRepository(Space);
      const dbMembersRepository = dataSource.getRepository(Member);
      const user = await dbUserRepo.insert({
        status: 'PENDING',
      });
      const space = await dbSpacesRepository.insert({
        name: faker.word.noun(),
        status: 'ACTIVE',
      });
      const member = await dbMembersRepository.insert({
        user: user.generatedMaps[0],
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        status: faker.helpers.arrayElement(MemberStatusKeys),
        role: faker.helpers.arrayElement(MemberRoleKeys),
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      const after = Date.now();

      const createdAt = member.generatedMaps[0].createdAt;
      const updatedAt = member.generatedMaps[0].updatedAt;

      if (!(createdAt instanceof Date && updatedAt instanceof Date)) {
        throw new Error('createdAt and/or updatedAt is not a Date');
      }

      expect(createdAt).toEqual(updatedAt);

      expect(createdAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(createdAt.getTime()).toBeLessThanOrEqual(after);

      expect(updatedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(updatedAt.getTime()).toBeLessThanOrEqual(after);
    });

    it('should update updatedAt when updating a member', async () => {
      const dbUserRepo = dataSource.getRepository(User);
      const dbSpacesRepository = dataSource.getRepository(Space);
      const dbMembersRepository = dataSource.getRepository(Member);
      const user = await dbUserRepo.insert({
        status: 'PENDING',
      });
      const space = await dbSpacesRepository.insert({
        name: faker.word.noun(),
        status: 'ACTIVE',
      });
      const prevMember = await dbMembersRepository.insert({
        user: user.generatedMaps[0],
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        status: 'ACTIVE',
        role: faker.helpers.arrayElement(MemberRoleKeys),
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      const memberId = prevMember.identifiers[0].id as User['id'];
      await dbMembersRepository.update(memberId, {
        status: 'DECLINED',
      });
      const updatedMember = await dbMembersRepository.findOneOrFail({
        where: { id: memberId },
      });

      const prevUpdatedAt = prevMember.generatedMaps[0].updatedAt;

      if (!(prevUpdatedAt instanceof Date)) {
        throw new Error('prevUpdatedAt is not a Date');
      }

      expect(prevUpdatedAt.getTime()).toBeLessThanOrEqual(
        updatedMember.updatedAt.getTime(),
      );
    });
  });

  describe('findOneOrFail', () => {
    it('should find a member', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const memberName = nameBuilder();
      const memberStatus = faker.helpers.arrayElement(MemberStatusKeys);
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: spaceStatus,
      });
      const member = await dbMembersRepository.insert({
        user: user.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName,
        status: memberStatus,
        role: memberRole,
        invitedBy: memberInvitedBy,
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.findOneOrFail({ id: memberId }),
      ).resolves.toEqual({
        createdAt: expect.any(Date),
        id: memberId,
        name: memberName,
        alias: null,
        role: memberRole,
        status: memberStatus,
        invitedBy: memberInvitedBy,
        inviteExpiresAt: null,
        updatedAt: expect.any(Date),
      });
    });

    it('should throw an error if the member does not exist', async () => {
      const memberId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.findOneOrFail({ id: memberId }),
      ).rejects.toThrow('Member not found.');
    });
  });

  describe('findOne', () => {
    it('should find a member', async () => {
      const userStatus = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const memberName = nameBuilder();
      const memberStatus = faker.helpers.arrayElement(MemberStatusKeys);
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const user = await dbUserRepo.insert({
        status: userStatus,
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: spaceStatus,
      });
      const member = await dbMembersRepository.insert({
        user: user.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName,
        status: memberStatus,
        role: memberRole,
        invitedBy: memberInvitedBy,
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.findOne({ id: memberId }),
      ).resolves.toEqual({
        createdAt: expect.any(Date),
        id: memberId,
        name: memberName,
        alias: null,
        role: memberRole,
        status: memberStatus,
        invitedBy: memberInvitedBy,
        inviteExpiresAt: null,
        updatedAt: expect.any(Date),
      });
    });

    it('should return null if the member does not exist', async () => {
      const memberId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.findOne({ id: memberId }),
      ).resolves.toBeNull();
    });
  });

  describe('findOrFail', () => {
    it('should find members', async () => {
      const userStatus1 = faker.helpers.arrayElement(UserStatusKeys);
      const userStatus2 = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const memberName1 = faker.word.noun();
      const memberName2 = faker.word.noun();
      const memberStatus1 = faker.helpers.arrayElement(MemberStatusKeys);
      const memberStatus2 = faker.helpers.arrayElement(MemberStatusKeys);
      const memberRole1 = faker.helpers.arrayElement(MemberRoleKeys);
      const memberRole2 = faker.helpers.arrayElement(MemberRoleKeys);
      const member1InvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const member2InvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const user1 = await dbUserRepo.insert({
        status: userStatus1,
      });
      const user2 = await dbUserRepo.insert({
        status: userStatus2,
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: spaceStatus,
      });
      const member1 = await dbMembersRepository.insert({
        user: user1.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName1,
        status: memberStatus1,
        role: memberRole1,
        invitedBy: member1InvitedBy,
      });
      const memberId1 = member1.identifiers[0].id as Member['id'];
      const member2 = await dbMembersRepository.insert({
        user: user2.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName2,
        status: memberStatus2,
        role: memberRole2,
        invitedBy: member2InvitedBy,
      });
      const memberId2 = member2.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.findOrFail({
          where: { id: In([memberId1, memberId2]) },
        }),
      ).resolves.toEqual([
        {
          createdAt: expect.any(Date),
          id: memberId1,
          name: memberName1,
          alias: null,
          role: memberRole1,
          status: memberStatus1,
          invitedBy: member1InvitedBy,
          inviteExpiresAt: null,
          updatedAt: expect.any(Date),
        },
        {
          createdAt: expect.any(Date),
          id: memberId2,
          name: memberName2,
          alias: null,
          role: memberRole2,
          status: memberStatus2,
          invitedBy: member2InvitedBy,
          inviteExpiresAt: null,
          updatedAt: expect.any(Date),
        },
      ]);
    });

    it('should throw an error if members do not exist', async () => {
      const memberId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.findOrFail({ where: { id: memberId } }),
      ).rejects.toThrow('No members found.');
    });
  });

  describe('find', () => {
    it('should find members', async () => {
      const userStatus1 = faker.helpers.arrayElement(UserStatusKeys);
      const userStatus2 = faker.helpers.arrayElement(UserStatusKeys);
      const spaceName = nameBuilder();
      const spaceStatus = faker.helpers.arrayElement(SpaceStatusKeys);
      const memberName1 = faker.word.noun();
      const memberName2 = faker.word.noun();
      const memberStatus1 = faker.helpers.arrayElement(MemberStatusKeys);
      const member2Status = faker.helpers.arrayElement(MemberStatusKeys);
      const memberRole1 = faker.helpers.arrayElement(MemberRoleKeys);
      const memberRole2 = faker.helpers.arrayElement(MemberRoleKeys);
      const member1InvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const member2InvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const user1 = await dbUserRepo.insert({
        status: userStatus1,
      });
      const user2 = await dbUserRepo.insert({
        status: userStatus2,
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: spaceStatus,
      });
      const member1 = await dbMembersRepository.insert({
        user: user1.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName1,
        status: memberStatus1,
        role: memberRole1,
        invitedBy: member1InvitedBy,
      });
      const memberId1 = member1.identifiers[0].id as Member['id'];
      const member2 = await dbMembersRepository.insert({
        user: user2.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName2,
        status: member2Status,
        role: memberRole2,
        invitedBy: member2InvitedBy,
      });
      const memberId2 = member2.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.find({ where: { id: In([memberId1, memberId2]) } }),
      ).resolves.toEqual([
        {
          createdAt: expect.any(Date),
          id: memberId1,
          name: memberName1,
          alias: null,
          role: memberRole1,
          status: memberStatus1,
          invitedBy: member1InvitedBy,
          inviteExpiresAt: null,
          updatedAt: expect.any(Date),
        },
        {
          createdAt: expect.any(Date),
          id: memberId2,
          name: memberName2,
          alias: null,
          role: memberRole2,
          status: member2Status,
          invitedBy: member2InvitedBy,
          inviteExpiresAt: null,
          updatedAt: expect.any(Date),
        },
      ]);
    });

    it('should return an empty array if members do not exist', async () => {
      const memberId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.find({ where: { id: memberId } }),
      ).resolves.toEqual([]);
    });
  });

  describe('inviteUsers', () => {
    it('should invite users to a space and return the members', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const inviteExpiresAt = faker.date.future();
      const {
        userId: adminUserId,
        user: owner,
        authPayload,
      } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      const spaceUuid = space.generatedMaps[0].uuid;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      const users = faker.helpers.multiple(
        () => {
          return {
            type: InviteType.Wallet,
            address: getAddress(faker.finance.ethereumAddress()),
            role: faker.helpers.arrayElement(MemberRoleKeys),
            name: faker.person.firstName(),
          };
        },
        { count: { min: 2, max: 5 } },
      );

      const member = await membersRepository.inviteUsers({
        actorUserId: Number(authPayload.sub),
        spaceId,
        users,
        inviteExpiresAt,
      });

      expect(member).toEqual(
        users.map((user) => {
          return {
            userId: expect.any(Number),
            spaceId,
            spaceUuid,
            name: user.name,
            role: user.role,
            status: 'INVITED',
            invitedBy: adminUserId,
          };
        }),
      );
    });

    it('should invite users as OIDC admin with invitedBy set to user id', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const inviteExpiresAt = faker.date.future();
      const {
        userId: adminUserId,
        user: owner,
        authPayload,
      } = await createOidcUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      const spaceUuid = space.generatedMaps[0].uuid;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      const users = faker.helpers.multiple(
        () => {
          return {
            type: InviteType.Wallet,
            address: getAddress(faker.finance.ethereumAddress()),
            role: faker.helpers.arrayElement(MemberRoleKeys),
            name: faker.person.firstName(),
          };
        },
        { count: { min: 2, max: 5 } },
      );

      const member = await membersRepository.inviteUsers({
        actorUserId: Number(authPayload.sub),
        spaceId,
        users,
        inviteExpiresAt,
      });

      expect(member).toEqual(
        users.map((user) => {
          return {
            userId: expect.any(Number),
            spaceId,
            spaceUuid,
            name: user.name,
            role: user.role,
            status: 'INVITED',
            invitedBy: adminUserId,
          };
        }),
      );
    });

    it('should not create PENDING users for existing ones', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const inviteExpiresAt = faker.date.future();
      const { user: owner, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      const member = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const memberWallet = getAddress(faker.finance.ethereumAddress());
      await dbWalletRepo.insert({
        user: member.generatedMaps[0],
        address: memberWallet,
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const memberName = nameBuilder();

      await membersRepository.inviteUsers({
        actorUserId: Number(authPayload.sub),
        spaceId,
        users: [
          {
            type: InviteType.Wallet,
            address: memberWallet,
            role: memberRole,
            name: memberName,
          },
        ],
        inviteExpiresAt,
      });

      await expect(
        dbWalletRepo.find({
          where: {
            address: memberWallet,
          },
          relations: { user: true },
        }),
      ).resolves.toEqual([
        {
          address: memberWallet,
          addressIndex: null,
          createdAt: expect.any(Date),
          id: expect.any(Number),
          updatedAt: expect.any(Date),
          user: {
            createdAt: expect.any(Date),
            email: null,
            emailIndex: null,
            extUserId: null,
            authUserId: null,
            id: member.generatedMaps[0].id,
            status: 'ACTIVE',
            updatedAt: expect.any(Date),
          },
        },
      ]);
    });

    it('should update an existing invite when reinviting the same user to the same space', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const existingInviteExpiresAt = new Date(Date.now() + 30 * 60 * 1000);
      const renewedInviteExpiresAt = new Date(Date.now() + 60 * 60 * 1000);
      const {
        user: owner,
        userId: ownerId,
        authPayload,
      } = await createSiweUser();
      const inviteeAddress = getAddress(faker.finance.ethereumAddress());
      const inviteeName = faker.person.firstName();
      const updatedInviteeName = faker.person.firstName();
      const invitee = await dbUserRepo.insert({
        status: 'PENDING',
      });
      await dbWalletRepo.insert({
        user: invitee.generatedMaps[0],
        address: inviteeAddress,
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      const spaceUuid = space.generatedMaps[0].uuid;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      const existingInvite = await dbMembersRepository.insert({
        user: invitee.generatedMaps[0],
        space: space.generatedMaps[0],
        name: inviteeName,
        role: 'MEMBER',
        status: 'INVITED',
        invitedBy: ownerId,
        inviteExpiresAt: existingInviteExpiresAt,
      });
      const existingInviteId = existingInvite.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.inviteUsers({
          actorUserId: Number(authPayload.sub),
          spaceId,
          users: [
            {
              type: InviteType.Wallet,
              address: inviteeAddress,
              role: 'ADMIN',
              name: updatedInviteeName,
            },
          ],
          inviteExpiresAt: renewedInviteExpiresAt,
        }),
      ).resolves.toEqual([
        {
          userId: invitee.generatedMaps[0].id,
          spaceId,
          spaceUuid,
          name: updatedInviteeName,
          role: 'ADMIN',
          status: 'INVITED',
          invitedBy: ownerId,
        },
      ]);

      await expect(
        dbMembersRepository.findOneOrFail({
          where: { id: existingInviteId },
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          id: existingInviteId,
          name: updatedInviteeName,
          role: 'ADMIN',
          status: 'INVITED',
          invitedBy: ownerId,
          inviteExpiresAt: renewedInviteExpiresAt,
        }),
      );
    });

    it('should refuse a pending invite, and leave it unchanged, when told not to renew it', async () => {
      const inviteExpiresAt = new Date(Date.now() + 30 * 60 * 1000);
      const { user: owner, userId: ownerId } = await createSiweUser();
      const inviteeAddress = getAddress(faker.finance.ethereumAddress());
      const inviteeName = nameBuilder();
      const invitee = await dbUserRepo.insert({ status: 'PENDING' });
      await dbWalletRepo.insert({
        user: invitee.generatedMaps[0],
        address: inviteeAddress,
      });
      const space = await dbSpacesRepository.insert({
        name: nameBuilder(),
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: nameBuilder(),
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      const existingInvite = await dbMembersRepository.insert({
        user: invitee.generatedMaps[0],
        space: space.generatedMaps[0],
        name: inviteeName,
        role: 'MEMBER',
        status: 'INVITED',
        invitedBy: ownerId,
        inviteExpiresAt,
      });

      await expect(
        membersRepository.inviteUsers({
          actorUserId: ownerId,
          spaceId,
          users: [
            {
              type: InviteType.Wallet,
              address: inviteeAddress,
              role: 'ADMIN',
              name: nameBuilder(),
            },
          ],
          inviteExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          onExistingInvite: 'refuse',
        }),
      ).rejects.toBeInstanceOf(UniqueConstraintError);

      await expect(
        dbMembersRepository.findOneOrFail({
          where: { id: existingInvite.identifiers[0].id as Member['id'] },
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          name: inviteeName,
          role: 'MEMBER',
          inviteExpiresAt,
        }),
      );
    });

    it('should throw when reinviting an active member to the same space', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const { user: owner, authPayload } = await createSiweUser();
      const { user: activeMember } = await createSiweUser();
      const activeMemberAddress = getAddress(faker.finance.ethereumAddress());
      await dbWalletRepo.insert({
        user: activeMember,
        address: activeMemberAddress,
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      await dbMembersRepository.insert({
        user: activeMember,
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        role: 'MEMBER',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        inviteExpiresAt: null,
      });

      await expect(
        membersRepository.inviteUsers({
          actorUserId: Number(authPayload.sub),
          spaceId,
          users: [
            {
              type: InviteType.Wallet,
              address: activeMemberAddress,
              role: 'ADMIN',
              name: faker.person.firstName(),
            },
          ],
          inviteExpiresAt: faker.date.future(),
        }),
      ).rejects.toThrow(
        `${activeMemberAddress} is already in this workspace or has a pending invite.`,
      );
    });

    describe('re-inviting a declined member', () => {
      async function createSpaceWithDeclinedMember(): Promise<{
        ownerId: number;
        spaceId: Space['id'];
        spaceUuid: Space['uuid'];
        declinedMemberId: Member['id'];
        declined: Awaited<ReturnType<typeof createSiweUser>>;
      }> {
        const { user: owner, userId: ownerId } = await createSiweUser();
        const declined = await createSiweUser();
        const space = await dbSpacesRepository.insert({
          name: nameBuilder(),
          status: 'ACTIVE',
        });
        await dbMembersRepository.insert({
          user: owner,
          space: space.generatedMaps[0],
          name: nameBuilder(),
          role: 'ADMIN',
          status: 'ACTIVE',
          invitedBy: null,
        });
        const declinedMember = await dbMembersRepository.insert({
          user: declined.user,
          space: space.generatedMaps[0],
          name: nameBuilder(),
          role: 'MEMBER',
          status: 'DECLINED',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
          inviteExpiresAt: null,
        });
        return {
          ownerId,
          spaceId: space.generatedMaps[0].id,
          spaceUuid: space.generatedMaps[0].uuid,
          declinedMemberId: declinedMember.identifiers[0].id as Member['id'],
          declined,
        };
      }

      function reinvite(args: {
        ownerId: number;
        spaceId: Space['id'];
        address: Address;
        onExistingInvite?: ExistingInvitePolicy;
      }): ReturnType<MembersRepository['inviteUsers']> {
        return membersRepository.inviteUsers({
          actorUserId: args.ownerId,
          spaceId: args.spaceId,
          users: [
            {
              type: InviteType.Wallet,
              address: args.address,
              role: 'ADMIN',
              name: nameBuilder(),
            },
          ],
          inviteExpiresAt: faker.date.future(),
          onExistingInvite: args.onExistingInvite,
        });
      }

      it('should turn the declined row into a fresh invite the user can accept', async () => {
        const { ownerId, spaceId, spaceUuid, declinedMemberId, declined } =
          await createSpaceWithDeclinedMember();
        const name = nameBuilder();
        const inviteExpiresAt = faker.date.future();

        await expect(
          membersRepository.inviteUsers({
            actorUserId: ownerId,
            spaceId,
            users: [
              {
                type: InviteType.Wallet,
                address: declined.authPayloadDto.signer_address,
                role: 'ADMIN',
                name,
              },
            ],
            inviteExpiresAt,
          }),
        ).resolves.toEqual([
          {
            userId: declined.userId,
            spaceId,
            spaceUuid,
            name,
            role: 'ADMIN',
            status: 'INVITED',
            invitedBy: ownerId,
          },
        ]);
        await expect(
          dbMembersRepository.find({
            where: { user: { id: declined.userId }, space: { id: spaceId } },
          }),
        ).resolves.toEqual([
          expect.objectContaining({
            id: declinedMemberId,
            name,
            role: 'ADMIN',
            status: 'INVITED',
            invitedBy: ownerId,
            inviteExpiresAt,
          }),
        ]);

        await membersRepository.acceptInvite({
          authPayload: declined.authPayload,
          spaceId,
          payload: { name },
        });

        await expect(
          dbMembersRepository.findOneOrFail({
            where: { id: declinedMemberId },
          }),
        ).resolves.toEqual(
          expect.objectContaining({
            status: 'ACTIVE',
            role: 'ADMIN',
            inviteExpiresAt: null,
          }),
        );
      });

      it('should refuse, and leave the declined row unchanged, when told not to renew', async () => {
        const { ownerId, spaceId, declinedMemberId, declined } =
          await createSpaceWithDeclinedMember();
        const before = await dbMembersRepository.findOneOrFail({
          where: { id: declinedMemberId },
        });

        await expect(
          reinvite({
            ownerId,
            spaceId,
            address: declined.authPayloadDto.signer_address,
            onExistingInvite: 'refuse',
          }),
        ).rejects.toThrow(
          `${declined.authPayloadDto.signer_address} is already in this workspace or has a pending invite.`,
        );
        await expect(
          dbMembersRepository.findOneOrFail({
            where: { id: declinedMemberId },
          }),
        ).resolves.toEqual(before);
      });

      it('should refuse a re-invite that loses the row to a concurrent re-invite', async ({
        signal,
      }) => {
        const { ownerId, spaceId, declinedMemberId, declined } =
          await createSpaceWithDeclinedMember();
        const winnerName = nameBuilder();
        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
          await queryRunner.manager.update(Member, declinedMemberId, {
            name: winnerName,
            status: 'INVITED',
            inviteExpiresAt: faker.date.future(),
          });

          const loser = reinvite({
            ownerId,
            spaceId,
            address: declined.authPayloadDto.signer_address,
          });
          await waitUntilBlockedBy({
            dataSource,
            holder: queryRunner,
            call: loser,
            signal,
          });
          await queryRunner.commitTransaction();

          await expect(loser).rejects.toBeInstanceOf(UniqueConstraintError);
        } finally {
          if (queryRunner.isTransactionActive) {
            await queryRunner.rollbackTransaction();
          }
          await queryRunner.release();
        }
        await expect(
          dbMembersRepository.findOneOrFail({
            where: { id: declinedMemberId },
          }),
        ).resolves.toEqual(
          expect.objectContaining({ name: winnerName, status: 'INVITED' }),
        );
      });
    });

    it('should invite by email, creating a PENDING placeholder user', async () => {
      const inviteExpiresAt = faker.date.future();
      const { user: owner, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: nameBuilder(),
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: nameBuilder(),
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      const inviteEmail = EmailAddressSchema.parse(faker.internet.email());
      const inviteName = nameBuilder();

      const invitations = await membersRepository.inviteUsers({
        actorUserId: Number(authPayload.sub),
        spaceId,
        users: [
          {
            type: InviteType.Email,
            email: inviteEmail,
            role: 'MEMBER',
            name: inviteName,
          },
        ],
        inviteExpiresAt,
      });

      expect(invitations).toHaveLength(1);
      const placeholder = await dbUserRepo.findOneOrFail({
        where: { id: invitations[0].userId },
      });
      expect(placeholder.status).toBe('PENDING');
      expect(placeholder.email).toBe(inviteEmail);
      expect(placeholder.extUserId).toBeNull();
    });

    it('should reuse the existing user when invited by email matches an ACTIVE account', async () => {
      const inviteExpiresAt = faker.date.future();
      const { user: owner, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: nameBuilder(),
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: nameBuilder(),
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      const existingEmail = EmailAddressSchema.parse(faker.internet.email());
      const existingInsert = await dbUserRepo.insert({
        status: 'ACTIVE',
        email: existingEmail,
        extUserId: faker.string.uuid(),
      });
      const existingUserId = existingInsert.generatedMaps[0].id;

      const invitations = await membersRepository.inviteUsers({
        actorUserId: Number(authPayload.sub),
        spaceId,
        users: [
          {
            type: InviteType.Email,
            email: existingEmail,
            role: 'MEMBER',
            name: nameBuilder(),
          },
        ],
        inviteExpiresAt,
      });

      expect(invitations).toHaveLength(1);
      expect(invitations[0].userId).toBe(existingUserId);
    });

    it('should return the invitation of each user in input order, emails and wallets mixed', async () => {
      const inviteExpiresAt = faker.date.future();
      const { user: owner, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: nameBuilder(),
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: nameBuilder(),
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      const emailInvite = (): InviteUserInput => ({
        type: InviteType.Email,
        email: EmailAddressSchema.parse(faker.internet.email()),
        role: 'MEMBER',
        name: nameBuilder(),
      });
      const walletInvite = (): InviteUserInput => ({
        type: InviteType.Wallet,
        address: getAddress(faker.finance.ethereumAddress()),
        role: 'MEMBER',
        name: nameBuilder(),
      });
      const users = faker.helpers.shuffle([
        emailInvite(),
        emailInvite(),
        walletInvite(),
        walletInvite(),
      ]);

      const invitations = await membersRepository.inviteUsers({
        actorUserId: Number(authPayload.sub),
        spaceId,
        users,
        inviteExpiresAt,
      });

      expect(invitations.map(({ name }) => name)).toEqual(
        users.map(({ name }) => name),
      );
      for (const [index, user] of users.entries()) {
        if (user.type === InviteType.Email) {
          const invitee = await dbUserRepo.findOneOrFail({
            where: { id: invitations[index].userId },
          });
          expect(invitee.email).toBe(user.email);
        }
      }
    });

    describe('provisioning', () => {
      async function createSpaceWithAdmin(): Promise<{
        actorUserId: number;
        spaceId: Space['id'];
      }> {
        const { userId, user } = await createSiweUser();
        const space = await dbSpacesRepository.insert({
          name: nameBuilder(),
          status: 'ACTIVE',
        });
        await dbMembersRepository.insert({
          user,
          space: space.generatedMaps[0],
          name: nameBuilder(),
          role: 'ADMIN',
          status: 'ACTIVE',
          invitedBy: null,
        });
        return { actorUserId: userId, spaceId: space.generatedMaps[0].id };
      }

      it('should store the ids of new wallet and email invitees', async () => {
        const { actorUserId, spaceId } = await createSpaceWithAdmin();
        const walletInvite = walletInviteUserDtoBuilder().build();
        const emailInvite = emailInviteUserDtoBuilder().build();
        const walletAuthUserId = fakeUuid();
        const emailAuthUserId = fakeUuid();
        userProvisioningRepository.provision.mockImplementation((identity) =>
          Promise.resolve(
            'address' in identity ? walletAuthUserId : emailAuthUserId,
          ),
        );

        const [walletInvitation, emailInvitation] =
          await membersRepository.inviteUsers({
            actorUserId,
            spaceId,
            users: [walletInvite, emailInvite],
            inviteExpiresAt: faker.date.future(),
          });

        await expect(
          dbUserRepo.findOneByOrFail({ id: walletInvitation.userId }),
        ).resolves.toEqual(
          expect.objectContaining({
            status: 'PENDING',
            authUserId: walletAuthUserId,
          }),
        );
        await expect(
          dbUserRepo.findOneByOrFail({ id: emailInvitation.userId }),
        ).resolves.toEqual(
          expect.objectContaining({
            status: 'PENDING',
            authUserId: emailAuthUserId,
          }),
        );
      });

      it('should provision only the email with no user yet', async () => {
        const { actorUserId, spaceId } = await createSpaceWithAdmin();
        const knownInvite = emailInviteUserDtoBuilder().build();
        const newInvite = emailInviteUserDtoBuilder().build();
        const authUserId = fakeUuid();
        const known = await dbUserRepo.insert({
          status: 'ACTIVE',
          email: knownInvite.email,
          authUserId,
        });

        const [knownInvitation] = await membersRepository.inviteUsers({
          actorUserId,
          spaceId,
          users: [knownInvite, newInvite],
          inviteExpiresAt: faker.date.future(),
        });

        expect(
          userProvisioningRepository.provision,
        ).toHaveBeenCalledExactlyOnceWith({ email: newInvite.email });
        expect(knownInvitation.userId).toBe(known.identifiers[0].id);
        await expect(
          dbUserRepo.findOneByOrFail({ id: knownInvitation.userId }),
        ).resolves.toEqual(expect.objectContaining({ authUserId }));
      });

      it('should save nothing when one invitee cannot be provisioned', async () => {
        const { actorUserId, spaceId } = await createSpaceWithAdmin();
        const failure = new DataSourceError(
          faker.lorem.sentence(),
          HttpStatus.SERVICE_UNAVAILABLE,
        );
        userProvisioningRepository.provision
          .mockResolvedValueOnce(fakeUuid())
          .mockRejectedValueOnce(failure);

        await expect(
          membersRepository.inviteUsers({
            actorUserId,
            spaceId,
            users: [
              walletInviteUserDtoBuilder().build(),
              emailInviteUserDtoBuilder().build(),
            ],
            inviteExpiresAt: faker.date.future(),
          }),
        ).rejects.toBe(failure);

        // Only the admin.
        await expect(dbUserRepo.count()).resolves.toBe(1);
        await expect(dbMembersRepository.count()).resolves.toBe(1);
        expect(spaceAuditRepository.record).not.toHaveBeenCalled();
      });

      it('should save nothing when the account belongs to another user', async () => {
        const { actorUserId, spaceId } = await createSpaceWithAdmin();
        const authUserId = fakeUuid();
        await dbUserRepo.insert({ status: 'ACTIVE', authUserId });
        userProvisioningRepository.provision
          .mockResolvedValueOnce(fakeUuid())
          .mockResolvedValueOnce(authUserId);

        await expect(
          membersRepository.inviteUsers({
            actorUserId,
            spaceId,
            users: [
              walletInviteUserDtoBuilder().build(),
              emailInviteUserDtoBuilder().build(),
            ],
            inviteExpiresAt: faker.date.future(),
          }),
        ).rejects.toThrow(
          new UniqueConstraintError('One of the users cannot be invited.'),
        );

        // The admin and the owner of the account.
        await expect(dbUserRepo.count()).resolves.toBe(2);
        await expect(dbMembersRepository.count()).resolves.toBe(1);
      });

      describe('when an invitee with a user changes while another is provisioned', () => {
        /** Runs `change` during the call for the new invitee, then expects nothing to be saved. */
        async function expectInviteRefused(args: {
          knownInvite: InviteUserInput;
          change: () => Promise<unknown>;
        }): Promise<void> {
          const { actorUserId, spaceId } = await createSpaceWithAdmin();
          let userIdsAfterChange: Array<User['id']> = [];
          userProvisioningRepository.provision.mockImplementationOnce(
            async () => {
              await args.change();
              userIdsAfterChange = await findUserIds();
              return fakeUuid();
            },
          );

          await expect(
            membersRepository.inviteUsers({
              actorUserId,
              spaceId,
              users: [args.knownInvite, emailInviteUserDtoBuilder().build()],
              inviteExpiresAt: faker.date.future(),
            }),
          ).rejects.toThrow(
            new UniqueConstraintError(
              'One of the users changed during the invite. Try again.',
            ),
          );

          expect(userProvisioningRepository.provision).toHaveBeenCalledTimes(1);
          await expect(findUserIds()).resolves.toEqual(userIdsAfterChange);
          // Only the admin.
          await expect(dbMembersRepository.count()).resolves.toBe(1);
        }

        async function findUserIds(): Promise<Array<User['id']>> {
          const users = await dbUserRepo.find({ order: { id: 'ASC' } });
          return users.map((user) => user.id);
        }

        async function insertUser(user: Partial<User>): Promise<User['id']> {
          const { identifiers } = await dbUserRepo.insert({
            status: 'ACTIVE',
            ...user,
          });
          return identifiers[0].id;
        }

        it('should save nothing when the wallet moved to another user', async () => {
          const knownInvite = walletInviteUserDtoBuilder().build();
          const { address } = knownInvite;
          const previousOwner = await insertUser({});
          await dbWalletRepo.insert({ address, user: { id: previousOwner } });

          await expectInviteRefused({
            knownInvite,
            change: async () => {
              await dbWalletRepo.delete({ address });
              const newOwner = await insertUser({});
              await dbWalletRepo.insert({ address, user: { id: newOwner } });
            },
          });
        });

        it('should save nothing when the user of the wallet was deleted', async () => {
          const knownInvite = walletInviteUserDtoBuilder().build();
          const id = await insertUser({});
          await dbWalletRepo.insert({
            address: knownInvite.address,
            user: { id },
          });

          await expectInviteRefused({
            knownInvite,
            change: () => dbUserRepo.delete({ id }),
          });
        });

        it('should save nothing when the user of the email was deleted', async () => {
          const knownInvite = emailInviteUserDtoBuilder().build();
          const id = await insertUser({ email: knownInvite.email });

          await expectInviteRefused({
            knownInvite,
            change: () => dbUserRepo.delete({ id }),
          });
        });
      });

      it('should keep the account of a user who adds the invited wallet meanwhile', async () => {
        const { actorUserId, spaceId } = await createSpaceWithAdmin();
        const invite = walletInviteUserDtoBuilder().build();
        const authUserId = fakeUuid();
        const { identifiers } = await dbUserRepo.insert({
          status: 'ACTIVE',
          authUserId,
        });
        const { id } = identifiers[0];
        userProvisioningRepository.provision.mockImplementationOnce(
          async () => {
            await dbWalletRepo.insert({
              address: invite.address,
              user: { id },
            });
            return fakeUuid();
          },
        );
        const inviteWallet = (): Promise<Array<Invitation>> =>
          membersRepository.inviteUsers({
            actorUserId,
            spaceId,
            users: [invite],
            inviteExpiresAt: faker.date.future(),
          });

        await expect(inviteWallet()).rejects.toThrow(
          new UniqueConstraintError(
            'One of the users changed during the invite. Try again.',
          ),
        );

        await expect(dbUserRepo.findOneByOrFail({ id })).resolves.toEqual(
          expect.objectContaining({ authUserId }),
        );
        // Only the admin.
        await expect(dbMembersRepository.count()).resolves.toBe(1);

        // The wallet now has a user, so a second try needs no account.
        await expect(inviteWallet()).resolves.toEqual([
          expect.objectContaining({ userId: id }),
        ]);
        expect(userProvisioningRepository.provision).toHaveBeenCalledTimes(1);
        await expect(dbUserRepo.findOneByOrFail({ id })).resolves.toEqual(
          expect.objectContaining({ authUserId }),
        );
      });

      it('should link one user when two spaces invite the same new wallet at once', async () => {
        const first = await createSpaceWithAdmin();
        const second = await createSpaceWithAdmin();
        const invite = walletInviteUserDtoBuilder().build();
        const authUserId = fakeUuid();
        // Holds the first call until the second one, so that both invites look
        // the wallet up before either creates its user.
        const bothInvitesProvision = Promise.withResolvers<void>();
        userProvisioningRepository.provision
          .mockImplementationOnce(async () => {
            await bothInvitesProvision.promise;
            return authUserId;
          })
          .mockImplementationOnce(() => {
            bothInvitesProvision.resolve();
            return Promise.resolve(authUserId);
          });

        const [[firstInvitation], [secondInvitation]] = await Promise.all(
          [first, second].map((space) =>
            membersRepository.inviteUsers({
              ...space,
              users: [invite],
              inviteExpiresAt: faker.date.future(),
            }),
          ),
        );

        expect(userProvisioningRepository.provision).toHaveBeenCalledTimes(2);
        expect(firstInvitation.userId).toBe(secondInvitation.userId);
        await expect(dbUserRepo.findBy({ authUserId })).resolves.toEqual([
          expect.objectContaining({ id: firstInvitation.userId }),
        ]);
      });
    });

    it('should throw an error if the space does not exist', async () => {
      const inviteExpiresAt = faker.date.future();
      const { authPayload } = await createSiweUser();
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });
      const users: Array<InviteUserInput> = [];

      await expect(
        membersRepository.inviteUsers({
          actorUserId: Number(authPayload.sub),
          spaceId,
          users,
          inviteExpiresAt,
        }),
      ).rejects.toThrow('Workspace not found.');
    });
  });

  describe('renewInvite', () => {
    it('should refresh the invite expiry once and refuse a second renewal within the cooldown', async () => {
      const invitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const inviteeName = nameBuilder();
      const expiredAt = faker.date.past();
      const renewedInviteExpiresAt = faker.date.future();
      const notRenewedSince = faker.date.recent();
      const invitee = await dbUserRepo.insert({ status: 'PENDING' });
      const space = await dbSpacesRepository.insert({
        name: nameBuilder(),
        status: 'ACTIVE',
      });
      const memberInsert = await dbMembersRepository.insert({
        user: invitee.generatedMaps[0],
        space: space.generatedMaps[0],
        name: inviteeName,
        role: 'MEMBER',
        status: 'INVITED',
        invitedBy,
        inviteExpiresAt: expiredAt,
        updatedAt: faker.date.past({ refDate: notRenewedSince }),
      });
      const memberId = memberInsert.identifiers[0].id as Member['id'];
      const inviteeId = invitee.identifiers[0].id as User['id'];
      const spaceId = space.generatedMaps[0].id as Space['id'];
      const spaceUuid = space.generatedMaps[0].uuid as Space['uuid'];

      await expect(
        membersRepository.renewInvite({
          memberId,
          inviteExpiresAt: renewedInviteExpiresAt,
          notRenewedSince,
          spaceId,
          spaceUuid,
          targetUserId: inviteeId,
          actorUserId: invitedBy,
        }),
      ).resolves.toBe(true);

      // Only the expiry changes; status/name/role/invitedBy are untouched.
      await expect(
        dbMembersRepository.findOneOrFail({ where: { id: memberId } }),
      ).resolves.toEqual(
        expect.objectContaining({
          id: memberId,
          name: inviteeName,
          role: 'MEMBER',
          status: 'INVITED',
          invitedBy,
          inviteExpiresAt: renewedInviteExpiresAt,
        }),
      );

      await expect(
        membersRepository.renewInvite({
          memberId,
          inviteExpiresAt: faker.date.future(),
          notRenewedSince,
          spaceId,
          spaceUuid,
          targetUserId: inviteeId,
          actorUserId: invitedBy,
        }),
      ).resolves.toBe(false);
      await expect(
        dbMembersRepository.findOneOrFail({ where: { id: memberId } }),
      ).resolves.toEqual(
        expect.objectContaining({ inviteExpiresAt: renewedInviteExpiresAt }),
      );
    });
  });

  describe('acceptInvite', () => {
    it('should accept an invite to a space, setting the member and user to ACTIVE', async () => {
      const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const memberInviteExpiresAt = faker.date.future();
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const admin = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const { userId, user, authPayload } = await createSiweUser({
        status: 'PENDING',
      });
      await dbWalletRepo.insert({
        user: admin.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin.generatedMaps[0],
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: memberInvitedBy,
      });
      const member = await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'INVITED',
        invitedBy: memberInvitedBy,
        inviteExpiresAt: memberInviteExpiresAt,
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await membersRepository.acceptInvite({
        authPayload,
        spaceId,
        payload: {
          name: memberName,
        },
      });

      await expect(
        dbMembersRepository.findOneOrFail({
          where: { id: memberId },
        }),
      ).resolves.toEqual({
        createdAt: expect.any(Date),
        id: memberId,
        name: memberName,
        alias: null,
        role: memberRole,
        status: 'ACTIVE',
        invitedBy: memberInvitedBy,
        inviteExpiresAt: null,
        updatedAt: expect.any(Date),
      });
      await expect(
        dbUserRepo.findOneOrFail({
          where: { id: userId },
        }),
      ).resolves.toEqual({
        createdAt: expect.any(Date),
        email: null,
        emailIndex: null,
        extUserId: null,
        authUserId: null,
        id: userId,
        status: 'ACTIVE', // No longer PENDING
        updatedAt: expect.any(Date),
      });
    });

    it('should accept an invite for OIDC user', async () => {
      const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const memberInviteExpiresAt = faker.date.future();
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const admin = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const { user, authPayload } = await createOidcUser({
        status: 'PENDING',
      });
      await dbWalletRepo.insert({
        user: admin.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin.generatedMaps[0],
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: memberInvitedBy,
      });
      const member = await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'INVITED',
        invitedBy: memberInvitedBy,
        inviteExpiresAt: memberInviteExpiresAt,
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await membersRepository.acceptInvite({
        authPayload,
        spaceId,
        payload: {
          name: memberName,
        },
      });

      await expect(
        dbMembersRepository.findOneOrFail({
          where: { id: memberId },
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          id: memberId,
          status: 'ACTIVE',
          name: memberName,
          inviteExpiresAt: null,
        }),
      );
    });

    it.each([
      ['SIWE', createSiweUser],
      ['OIDC', createOidcUser],
    ] as const)(
      'should accept an invite to a space and override the name (%s)',
      async (_label, createUser) => {
        const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
        const memberInviteExpiresAt = faker.date.future();
        const spaceName = nameBuilder();
        const adminName = nameBuilder();
        const memberName = nameBuilder();
        const admin = await dbUserRepo.insert({
          status: 'ACTIVE',
        });
        const { userId, user, authPayload } = await createUser({
          status: 'PENDING',
        });
        await dbWalletRepo.insert({
          user: admin.generatedMaps[0],
          address: getAddress(faker.finance.ethereumAddress()),
        });
        const space = await dbSpacesRepository.insert({
          name: spaceName,
          status: 'ACTIVE',
        });
        const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
        const spaceId = space.generatedMaps[0].id;
        await dbMembersRepository.insert({
          user: admin.generatedMaps[0],
          space: space.generatedMaps[0],
          name: adminName,
          role: 'ADMIN',
          status: 'ACTIVE',
          invitedBy: memberInvitedBy,
        });
        const member = await dbMembersRepository.insert({
          user,
          space: space.generatedMaps[0],
          name: memberName,
          role: memberRole,
          status: 'INVITED',
          invitedBy: memberInvitedBy,
          inviteExpiresAt: memberInviteExpiresAt,
        });
        const memberId = member.identifiers[0].id as Member['id'];
        const updatedName = nameBuilder();

        await membersRepository.acceptInvite({
          authPayload,
          spaceId,
          payload: {
            name: updatedName,
          },
        });

        await expect(
          dbMembersRepository.findOneOrFail({
            where: { id: memberId },
          }),
        ).resolves.toEqual({
          createdAt: expect.any(Date),
          id: memberId,
          name: updatedName,
          alias: null,
          role: memberRole,
          status: 'ACTIVE',
          invitedBy: memberInvitedBy,
          inviteExpiresAt: null,
          updatedAt: expect.any(Date),
        });
        await expect(
          dbUserRepo.findOneOrFail({
            where: { id: userId },
          }),
        ).resolves.toEqual({
          createdAt: expect.any(Date),
          email: null,
          emailIndex: null,
          extUserId: null,
          authUserId: null,
          id: userId,
          status: 'ACTIVE', // No longer PENDING
          updatedAt: expect.any(Date),
        });
      },
    );

    it('should not accept the invite if the user was not invited', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const { user: admin } = await createSiweUser();
      const { authPayload: nonMemberAuthPayload } = await createSiweUser({
        status: 'PENDING',
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin,
        space: space.generatedMaps[0],
        name: adminName,
        role: memberRole,
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.acceptInvite({
          authPayload: nonMemberAuthPayload,
          spaceId,
          payload: {
            name: adminName,
          },
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('should throw an error if not authenticated', async () => {
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });
      const memberName = nameBuilder();

      await expect(
        membersRepository.acceptInvite({
          authPayload: new AuthPayload(),
          spaceId,
          payload: {
            name: memberName,
          },
        }),
      ).rejects.toThrow('Not authenticated');
    });

    it('should throw if the user is not found', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });
      const memberName = nameBuilder();

      await expect(
        membersRepository.acceptInvite({
          authPayload: new AuthPayload(authPayloadDto),
          spaceId,
          payload: {
            name: memberName,
          },
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('should throw an error if the space does not exist', async () => {
      const memberName = nameBuilder();
      const { authPayload } = await createSiweUser({ status: 'PENDING' });
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.acceptInvite({
          authPayload,
          spaceId,
          payload: {
            name: memberName,
          },
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('should throw an error if the user is already a member of the space', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const { user: admin } = await createSiweUser();
      const { user: member, authPayload: memberAuthPayload } =
        await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      await dbMembersRepository.insert({
        user: member,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.acceptInvite({
          authPayload: memberAuthPayload,
          spaceId,
          payload: { name: memberName },
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('should throw an error if the user is not INVITED to the space', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const admin = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const { user, authPayload } = await createSiweUser({
        status: 'PENDING',
      });
      await dbWalletRepo.insert({
        user: admin.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin.generatedMaps[0],
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.acceptInvite({
          authPayload,
          spaceId,
          payload: {
            name: memberName,
          },
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('should throw GoneException if the invite has expired', async () => {
      const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const memberInviteExpiresAt = faker.date.past();

      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const admin = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const { userId, user, authPayload } = await createSiweUser({
        status: 'PENDING',
      });
      await dbWalletRepo.insert({
        user: admin.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin.generatedMaps[0],
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      const member = await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'INVITED',
        invitedBy: memberInvitedBy,
        inviteExpiresAt: memberInviteExpiresAt,
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.acceptInvite({
          authPayload,
          spaceId,
          payload: { name: memberName },
        }),
      ).rejects.toThrow(new GoneException('Invitation has expired.'));

      // The row is untouched: still INVITED with the same expiry, and the
      // user is still PENDING.
      await expect(
        dbMembersRepository.findOneOrFail({ where: { id: memberId } }),
      ).resolves.toEqual(
        expect.objectContaining({
          status: 'INVITED',
          inviteExpiresAt: memberInviteExpiresAt,
        }),
      );
      await expect(
        dbUserRepo.findOneOrFail({ where: { id: userId } }),
      ).resolves.toEqual(expect.objectContaining({ status: 'PENDING' }));
    });
  });

  describe('declineInvite', () => {
    it('should accept an invite to a space, setting the member to DECLINED', async () => {
      const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const memberInviteExpiresAt = faker.date.future();
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const admin = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const { userId, user, authPayload } = await createSiweUser({
        status: 'PENDING',
      });
      await dbWalletRepo.insert({
        user: admin.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin.generatedMaps[0],
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: memberInvitedBy,
      });
      const member = await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'INVITED',
        invitedBy: memberInvitedBy,
        inviteExpiresAt: memberInviteExpiresAt,
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await membersRepository.declineInvite({
        authPayload,
        spaceId,
      });

      await expect(
        dbMembersRepository.findOneOrFail({
          where: { id: memberId },
        }),
      ).resolves.toEqual({
        createdAt: expect.any(Date),
        id: memberId,
        name: memberName,
        alias: null,
        role: memberRole,
        status: 'DECLINED',
        invitedBy: memberInvitedBy,
        inviteExpiresAt: null,
        updatedAt: expect.any(Date),
      });
      await expect(
        dbUserRepo.findOneOrFail({
          where: { id: userId },
        }),
      ).resolves.toEqual({
        createdAt: expect.any(Date),
        email: null,
        emailIndex: null,
        extUserId: null,
        authUserId: null,
        id: userId,
        status: 'PENDING', // Remains PENDING
        updatedAt: expect.any(Date),
      });
    });

    it('should decline an invite for OIDC user', async () => {
      const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const memberInviteExpiresAt = faker.date.future();
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const admin = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const { user, authPayload } = await createOidcUser({
        status: 'PENDING',
      });
      await dbWalletRepo.insert({
        user: admin.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin.generatedMaps[0],
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: memberInvitedBy,
      });
      const member = await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'INVITED',
        invitedBy: memberInvitedBy,
        inviteExpiresAt: memberInviteExpiresAt,
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await membersRepository.declineInvite({
        authPayload,
        spaceId,
      });

      await expect(
        dbMembersRepository.findOneOrFail({
          where: { id: memberId },
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          id: memberId,
          status: 'DECLINED',
          name: memberName,
          inviteExpiresAt: null,
        }),
      );
    });

    it('should not decline the invite if the user was not invited', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const { user: admin } = await createSiweUser();
      const { authPayload: nonMemberAuthPayload } = await createSiweUser({
        status: 'PENDING',
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin,
        space: space.generatedMaps[0],
        name: adminName,
        role: memberRole,
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.declineInvite({
          authPayload: nonMemberAuthPayload,
          spaceId,
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('should throw an error if not authenticated', async () => {
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.declineInvite({
          authPayload: new AuthPayload(),
          spaceId,
        }),
      ).rejects.toThrow('Not authenticated');
    });

    it('should throw if the user is not found', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.declineInvite({
          authPayload: new AuthPayload(authPayloadDto),
          spaceId,
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('should throw an error if the space does not exist', async () => {
      const { authPayload } = await createSiweUser({ status: 'PENDING' });
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.declineInvite({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('should throw an error if the user is already a member of the space', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const { user: admin } = await createSiweUser();
      const { user: member, authPayload: memberAuthPayload } =
        await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      await dbMembersRepository.insert({
        user: member,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.declineInvite({
          authPayload: memberAuthPayload,
          spaceId,
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('should throw an error if the user is not INVITED to the space', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const admin = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const { user, authPayload } = await createSiweUser({
        status: 'PENDING',
      });
      await dbWalletRepo.insert({
        user: admin.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin.generatedMaps[0],
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.declineInvite({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('should throw GoneException if the invite has expired', async () => {
      const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const memberInviteExpiresAt = faker.date.past();
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const admin = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const { userId, user, authPayload } = await createSiweUser({
        status: 'PENDING',
      });
      await dbWalletRepo.insert({
        user: admin.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin.generatedMaps[0],
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      const member = await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'INVITED',
        invitedBy: memberInvitedBy,
        inviteExpiresAt: memberInviteExpiresAt,
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.declineInvite({ authPayload, spaceId }),
      ).rejects.toThrow(new GoneException('Invitation has expired.'));

      // The row is untouched: still INVITED with the same expiry, and the
      // user is still PENDING.
      await expect(
        dbMembersRepository.findOneOrFail({ where: { id: memberId } }),
      ).resolves.toEqual(
        expect.objectContaining({
          status: 'INVITED',
          inviteExpiresAt: memberInviteExpiresAt,
        }),
      );
      await expect(
        dbUserRepo.findOneOrFail({ where: { id: userId } }),
      ).resolves.toEqual(expect.objectContaining({ status: 'PENDING' }));
    });
  });

  describe('findAuthorizedMembersOrFail', () => {
    it('should find members by space id', async () => {
      const spaceName = nameBuilder();
      const memberName = nameBuilder();
      const userStatus = faker.helpers.arrayElement<'ACTIVE' | 'PENDING'>(
        UserStatusKeys,
      );
      const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const { userId, user, authPayload } = await createSiweUser({
        status: userStatus,
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      const member = await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'ACTIVE',
        invitedBy: memberInvitedBy,
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.findAuthorizedMembersOrFail({
          authPayload,
          spaceId,
        }),
      ).resolves.toEqual([
        {
          createdAt: expect.any(Date),
          id: memberId,
          name: memberName,
          alias: null,
          role: memberRole,
          status: 'ACTIVE',
          invitedBy: memberInvitedBy,
          inviteExpiresAt: null,
          updatedAt: expect.any(Date),
          user: {
            createdAt: expect.any(Date),
            email: null,
            emailIndex: null,
            extUserId: null,
            authUserId: null,
            id: userId,
            status: userStatus,
            updatedAt: expect.any(Date),
            // The SIWE user's wallet, attached by the read path.
            address: authPayload.signer_address,
          },
        },
      ]);
    });

    it('should attach the lowest-id wallet address for a member with several wallets', async () => {
      const { user, authPayload } = await createSiweUser();
      // A later wallet on the same account: higher serial id, so the
      // first (SIWE) wallet must win deterministically.
      await dbWalletRepo.insert({
        user,
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: nameBuilder(),
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: nameBuilder(),
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });

      const [member] = await membersRepository.findAuthorizedMembersOrFail({
        authPayload,
        spaceId,
      });

      expect(member.user.address).toBe(authPayload.signer_address);
    });

    it('should attach a null address for a member without wallets', async () => {
      const { user: admin, authPayload } = await createSiweUser();
      const { user: walletless, userId: walletlessUserId } =
        await createOidcUser();
      const space = await dbSpacesRepository.insert({
        name: nameBuilder(),
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin,
        space: space.generatedMaps[0],
        name: nameBuilder(),
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      await dbMembersRepository.insert({
        user: walletless,
        space: space.generatedMaps[0],
        name: nameBuilder(),
        role: 'MEMBER',
        status: 'ACTIVE',
        invitedBy: null,
      });

      const members = await membersRepository.findAuthorizedMembersOrFail({
        authPayload,
        spaceId,
      });

      const walletlessMember = members.find(
        (member) => member.user.id === walletlessUserId,
      );
      expect(walletlessMember?.user.address).toBeNull();
      const adminMember = members.find(
        (member) => member.user.id !== walletlessUserId,
      );
      expect(adminMember?.user.address).toBe(authPayload.signer_address);
    });

    it('should find members by space id for OIDC user', async () => {
      const spaceName = nameBuilder();
      const memberName = nameBuilder();
      const userStatus = faker.helpers.arrayElement<'ACTIVE' | 'PENDING'>(
        UserStatusKeys,
      );
      const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
      const { user, authPayload } = await createOidcUser({
        status: userStatus,
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
      const spaceId = space.generatedMaps[0].id;
      const member = await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: memberRole,
        status: 'ACTIVE',
        invitedBy: memberInvitedBy,
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.findAuthorizedMembersOrFail({
          authPayload,
          spaceId,
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          id: memberId,
          name: memberName,
          role: memberRole,
          status: 'ACTIVE',
        }),
      ]);
    });

    it('should throw an error if not authenticated', async () => {
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.findAuthorizedMembersOrFail({
          authPayload: new AuthPayload(),
          spaceId,
        }),
      ).rejects.toThrow('Not authenticated');
    });

    it('should throw if the user is not found', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.findAuthorizedMembersOrFail({
          authPayload: new AuthPayload(authPayloadDto),
          spaceId,
        }),
      ).rejects.toThrow(
        new ForbiddenException(
          'The user is not an active member of the workspace.',
        ),
      );
    });

    it('should throw an error if the user is not a member of the space', async () => {
      const userStatus = faker.helpers.arrayElement<'ACTIVE' | 'PENDING'>(
        UserStatusKeys,
      );
      const spaceName = nameBuilder();
      const { authPayload } = await createSiweUser({ status: userStatus });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;

      await expect(
        membersRepository.findAuthorizedMembersOrFail({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow(
        new ForbiddenException(
          'The user is not an active member of the workspace.',
        ),
      );
    });

    it('should throw an error if the user is not an active member of the space', async () => {
      const spaceName = nameBuilder();
      const { user, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        role: faker.helpers.arrayElement(MemberRoleKeys),
        status: 'DECLINED',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.findAuthorizedMembersOrFail({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow(
        new ForbiddenException(
          'The user is not an active member of the workspace.',
        ),
      );
    });

    it('should throw ForbiddenException for an expired invited caller', async () => {
      const spaceName = nameBuilder();
      const { user, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        role: faker.helpers.arrayElement(MemberRoleKeys),
        status: 'INVITED',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        inviteExpiresAt: faker.date.past(),
      });

      await expect(
        membersRepository.findAuthorizedMembersOrFail({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow(
        new ForbiddenException(
          'The user is not an active member of the workspace.',
        ),
      );
    });

    it('should return only their own membership state to a pending member (non-expired invite)', async () => {
      const { user, userId, authPayload } = await createSiweUser();
      const { user: admin, userId: adminUserId } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: nameBuilder(),
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin,
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        role: 'ADMIN',
        status: 'ACTIVE',
      });
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        role: faker.helpers.arrayElement(MemberRoleKeys),
        status: 'INVITED',
        invitedBy: adminUserId,
        inviteExpiresAt: faker.date.future(),
      });

      const members = await membersRepository.findAuthorizedMembersOrFail({
        authPayload,
        spaceId,
      });

      expect(members).toHaveLength(1);
      expect(members[0]).toEqual(
        expect.objectContaining({
          status: 'INVITED',
          user: expect.objectContaining({ id: userId }),
        }),
      );
    });

    it('should throw ForbiddenException for an invited caller with no invite expiry', async () => {
      const spaceName = nameBuilder();
      const { user, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        role: faker.helpers.arrayElement(MemberRoleKeys),
        status: 'INVITED',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        inviteExpiresAt: null,
      });

      await expect(
        membersRepository.findAuthorizedMembersOrFail({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow(
        new ForbiddenException(
          'The user is not an active member of the workspace.',
        ),
      );
    });
  });

  describe('findSelfMembershipOrFail', () => {
    it.each([
      ['SIWE', 'ACTIVE', createSiweUser],
      ['OIDC', 'ACTIVE', createOidcUser],
      ['SIWE', 'INVITED', createSiweUser],
      ['OIDC', 'INVITED', createOidcUser],
    ] as const)(
      'should return the membership row for a %s caller with %s status',
      async (_authLabel, memberStatus, createUser) => {
        const spaceName = nameBuilder();
        const memberName = nameBuilder();
        const memberInvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
        const { userId, user, authPayload } = await createUser();
        const space = await dbSpacesRepository.insert({
          name: spaceName,
          status: 'ACTIVE',
        });
        const memberRole = faker.helpers.arrayElement(MemberRoleKeys);
        const spaceId = space.generatedMaps[0].id;
        const member = await dbMembersRepository.insert({
          user,
          space: space.generatedMaps[0],
          name: memberName,
          role: memberRole,
          status: memberStatus,
          invitedBy: memberInvitedBy,
          inviteExpiresAt:
            memberStatus === 'INVITED' ? faker.date.future() : null,
        });
        const memberId = member.identifiers[0].id as Member['id'];

        await expect(
          membersRepository.findSelfMembershipOrFail({
            authPayload,
            spaceId,
          }),
        ).resolves.toEqual(
          expect.objectContaining({
            id: memberId,
            name: memberName,
            alias: null,
            role: memberRole,
            status: memberStatus,
            invitedBy: memberInvitedBy,
            user: expect.objectContaining({ id: userId }),
          }),
        );
      },
    );

    it.each([
      ['SIWE', createSiweUser],
      ['OIDC', createOidcUser],
    ] as const)(
      'should attach the %s caller’s wallet address, or null without wallets',
      async (authLabel, createUser) => {
        const { user, authPayload } = await createUser();
        const space = await dbSpacesRepository.insert({
          name: nameBuilder(),
          status: 'ACTIVE',
        });
        const spaceId = space.generatedMaps[0].id;
        await dbMembersRepository.insert({
          user,
          space: space.generatedMaps[0],
          name: nameBuilder(),
          role: faker.helpers.arrayElement(MemberRoleKeys),
          status: 'ACTIVE',
          invitedBy: null,
        });

        const member = await membersRepository.findSelfMembershipOrFail({
          authPayload,
          spaceId,
        });

        // A SIWE account carries its signer wallet; an OIDC account has none.
        expect(member.user.address).toBe(
          authLabel === 'SIWE' ? authPayload.signer_address : null,
        );
      },
    );

    it('should throw ForbiddenException for a DECLINED caller', async () => {
      const spaceName = nameBuilder();
      const { user, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        role: faker.helpers.arrayElement(MemberRoleKeys),
        status: 'DECLINED',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.findSelfMembershipOrFail({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow(
        new ForbiddenException(
          'The user is not an active member of the workspace.',
        ),
      );
    });

    it('should throw ForbiddenException for an expired invited caller', async () => {
      const spaceName = nameBuilder();
      const { user, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        role: faker.helpers.arrayElement(MemberRoleKeys),
        status: 'INVITED',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        inviteExpiresAt: faker.date.past(),
      });

      await expect(
        membersRepository.findSelfMembershipOrFail({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow(
        new ForbiddenException(
          'The user is not an active member of the workspace.',
        ),
      );
    });

    it('should throw ForbiddenException for an invited caller with no invite expiry', async () => {
      const spaceName = nameBuilder();
      const { user, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: faker.person.firstName(),
        role: faker.helpers.arrayElement(MemberRoleKeys),
        status: 'INVITED',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        inviteExpiresAt: null,
      });

      await expect(
        membersRepository.findSelfMembershipOrFail({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow(
        new ForbiddenException(
          'The user is not an active member of the workspace.',
        ),
      );
    });

    it('should throw ForbiddenException when the caller has no membership row in the space', async () => {
      const spaceName = nameBuilder();
      const { authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;

      await expect(
        membersRepository.findSelfMembershipOrFail({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow(
        new ForbiddenException(
          'The user is not an active member of the workspace.',
        ),
      );
    });
  });

  describe('updateRole', () => {
    it('should update the role of a member', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const { user: owner, authPayload } = await createSiweUser();
      const member = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const memberUserId = member.generatedMaps[0].id;
      await dbWalletRepo.insert({
        user: member.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      await dbMembersRepository.insert({
        user: member.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName,
        role: 'MEMBER',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.updateRole({
          actorUserId: Number(authPayload.sub),
          spaceId,
          role: 'ADMIN',
          userId: memberUserId,
        }),
      ).resolves.not.toThrow();
    });

    it('should update the role of a member as OIDC admin', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const { user: owner, authPayload } = await createOidcUser();
      const member = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const memberUserId = member.generatedMaps[0].id;
      await dbWalletRepo.insert({
        user: member.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      await dbMembersRepository.insert({
        user: member.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName,
        role: 'MEMBER',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.updateRole({
          actorUserId: Number(authPayload.sub),
          spaceId,
          role: 'ADMIN',
          userId: memberUserId,
        }),
      ).resolves.not.toThrow();
    });

    it.each([
      ['SIWE', createSiweUser],
      ['OIDC', createOidcUser],
    ] as const)(
      'should update the role of a member within the space only (%s)',
      async (_label, createUser) => {
        const spaceName = nameBuilder();
        const space2Name = faker.word.noun();
        const adminName = nameBuilder();
        const memberName = nameBuilder();
        const member2Name = nameBuilder();
        const { user: adminUser, authPayload } = await createUser();
        const { userId: memberUserId, user: memberUser } = await createUser();
        await dbWalletRepo.insert({
          user: memberUser,
          address: getAddress(faker.finance.ethereumAddress()),
        });
        const space = await dbSpacesRepository.insert({
          name: spaceName,
          status: 'ACTIVE',
        });
        const space2 = await dbSpacesRepository.insert({
          name: space2Name,
          status: 'ACTIVE',
        });
        const spaceId = space.generatedMaps[0].id;
        const space2Id = space2.generatedMaps[0].id;
        await dbMembersRepository.insert({
          user: adminUser,
          space: space.generatedMaps[0],
          name: adminName,
          role: 'ADMIN',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });
        // Add the user to space1
        await dbMembersRepository.insert({
          user: memberUser,
          space: space.generatedMaps[0],
          name: memberName,
          role: 'MEMBER',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });
        // Add the user to space2
        await dbMembersRepository.insert({
          user: memberUser,
          space: space2.generatedMaps[0],
          name: member2Name,
          role: 'MEMBER',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });

        await expect(
          membersRepository.updateRole({
            actorUserId: Number(authPayload.sub),
            spaceId,
            role: 'ADMIN',
            userId: memberUserId,
          }),
        ).resolves.not.toThrow();
        // Member role in space1 is updated
        await expect(
          membersRepository.findOneOrFail(
            {
              space: { id: spaceId },
              user: { id: memberUserId },
            },
            { space: true },
          ),
        ).resolves.toEqual({
          createdAt: expect.any(Date),
          id: expect.any(Number),
          name: memberName,
          alias: null,
          role: 'ADMIN',
          status: 'ACTIVE',
          invitedBy: expect.any(Number),
          inviteExpiresAt: null,
          updatedAt: expect.any(Date),
          space: expect.objectContaining({ id: spaceId }),
        });
        // Member role in space2 should not be affected
        await expect(
          membersRepository.findOneOrFail(
            {
              space: { id: space2Id },
              user: { id: memberUserId },
            },
            { space: true },
          ),
        ).resolves.toEqual({
          createdAt: expect.any(Date),
          id: expect.any(Number),
          name: member2Name,
          alias: null,
          role: 'MEMBER',
          status: 'ACTIVE',
          invitedBy: expect.any(Number),
          inviteExpiresAt: null,
          updatedAt: expect.any(Date),
          space: expect.objectContaining({ id: space2Id }),
        });
      },
    );

    it('should throw an error if downgrading the last ACTIVE ADMIN', async () => {
      const spaceName = nameBuilder();
      const memberName = nameBuilder();
      const { userId, user, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.updateRole({
          actorUserId: Number(authPayload.sub),
          spaceId,
          role: 'MEMBER',
          userId,
        }),
      ).rejects.toThrow('Cannot remove last admin.');
    });
  });

  describe('removeUser', () => {
    it('should remove the user', async () => {
      const spaceName = nameBuilder();
      const memberName = nameBuilder();
      const memberName2 = nameBuilder();
      const { user: owner, authPayload } = await createSiweUser();
      const memberUser = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const memberUserId = memberUser.generatedMaps[0].id;
      await dbWalletRepo.insert({
        user: memberUser.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: memberName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      const member = await dbMembersRepository.insert({
        user: memberUser.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName2,
        role: 'MEMBER',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.removeUser({
          actorUserId: Number(authPayload.sub),
          spaceId,
          userId: memberUserId,
        }),
      ).resolves.not.toThrow();

      await expect(
        dbMembersRepository.findOne({ where: { id: memberId } }),
      ).resolves.toBeNull();
    });

    it('should remove the user as OIDC admin', async () => {
      const spaceName = nameBuilder();
      const memberName = nameBuilder();
      const memberName2 = nameBuilder();
      const { user: owner, authPayload } = await createOidcUser();
      const memberUser = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const memberUserId = memberUser.generatedMaps[0].id;
      await dbWalletRepo.insert({
        user: memberUser.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: memberName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      const member = await dbMembersRepository.insert({
        user: memberUser.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName2,
        role: 'MEMBER',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      const memberId = member.identifiers[0].id as Member['id'];

      await expect(
        membersRepository.removeUser({
          actorUserId: Number(authPayload.sub),
          spaceId,
          userId: memberUserId,
        }),
      ).resolves.not.toThrow();

      await expect(
        dbMembersRepository.findOne({ where: { id: memberId } }),
      ).resolves.toBeNull();
    });

    it.each([
      ['SIWE', createSiweUser],
      ['OIDC', createOidcUser],
    ] as const)(
      'should keep the user as a member of other spaces (%s)',
      async (_label, createUser) => {
        const spaceName = nameBuilder();
        const space2Name = faker.word.noun();
        const adminName = nameBuilder();
        const memberName = nameBuilder();
        const admin2Name = nameBuilder();
        const member2Name = nameBuilder();
        const { user: owner, authPayload } = await createUser();
        const memberUser = await dbUserRepo.insert({
          status: 'ACTIVE',
        });
        const memberUserId = memberUser.generatedMaps[0].id;
        await dbWalletRepo.insert({
          user: memberUser.generatedMaps[0],
          address: getAddress(faker.finance.ethereumAddress()),
        });
        const space = await dbSpacesRepository.insert({
          name: spaceName,
          status: 'ACTIVE',
        });
        const space2 = await dbSpacesRepository.insert({
          name: space2Name,
          status: 'ACTIVE',
        });

        // Add as a member of space1
        const spaceId = space.generatedMaps[0].id;
        await dbMembersRepository.insert({
          user: owner,
          space: space.generatedMaps[0],
          name: adminName,
          role: 'ADMIN',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });
        const member = await dbMembersRepository.insert({
          user: memberUser.generatedMaps[0],
          space: space.generatedMaps[0],
          name: memberName,
          role: 'MEMBER',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });
        const memberId = member.identifiers[0].id as Member['id'];

        // Add as a member of space2
        await dbMembersRepository.insert({
          user: owner,
          space: space2.generatedMaps[0],
          name: admin2Name,
          role: 'ADMIN',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });
        const member2InvitedBy = faker.number.int({ max: DB_MAX_SAFE_INTEGER });
        const member2 = await dbMembersRepository.insert({
          user: memberUser.generatedMaps[0],
          space: space2.generatedMaps[0],
          name: member2Name,
          role: 'MEMBER',
          status: 'ACTIVE',
          invitedBy: member2InvitedBy,
        });
        const member2memberId = member2.identifiers[0].id as Member['id'];

        // Delete from space1
        await expect(
          membersRepository.removeUser({
            actorUserId: Number(authPayload.sub),
            spaceId,
            userId: memberUserId,
          }),
        ).resolves.not.toThrow();
        await expect(
          dbMembersRepository.findOne({ where: { id: memberId } }),
        ).resolves.toBeNull();

        // Ensure still a member of space2
        await expect(
          dbMembersRepository.findOne({ where: { id: member2memberId } }),
        ).resolves.toEqual({
          createdAt: expect.any(Date),
          id: member2memberId,
          name: member2Name,
          alias: null,
          role: 'MEMBER',
          status: 'ACTIVE',
          invitedBy: member2InvitedBy,
          inviteExpiresAt: null,
          updatedAt: expect.any(Date),
        });
      },
    );

    it.each([
      ['SIWE', createSiweUser],
      ['OIDC', createOidcUser],
    ] as const)(
      'should throw an error if removing the last ACTIVE ADMIN (%s)',
      async (_label, createUser) => {
        const spaceName = nameBuilder();
        const memberName = nameBuilder();
        const { userId, user, authPayload } = await createUser();
        const space = await dbSpacesRepository.insert({
          name: spaceName,
          status: 'ACTIVE',
        });
        const spaceId = space.generatedMaps[0].id;
        await dbMembersRepository.insert({
          user,
          name: memberName,
          space: space.generatedMaps[0],
          role: 'ADMIN',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });

        await expect(
          membersRepository.removeUser({
            actorUserId: Number(authPayload.sub),
            spaceId,
            userId,
          }),
        ).rejects.toThrow('Cannot remove last admin.');
      },
    );

    it('should throw an error if there are no members for the given space id', async () => {
      const { userId, authPayload } = await createSiweUser();
      const spaceId = faker.number.int({
        min: 69420,
        max: DB_MAX_SAFE_INTEGER,
      });

      await expect(
        membersRepository.removeUser({
          actorUserId: Number(authPayload.sub),
          spaceId,
          userId,
        }),
      ).rejects.toThrow('Member not found.');
    });

    it('should throw an error if the user is not a member of the space', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const { user: admin, authPayload } = await createSiweUser();
      const nonMember = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      const nonMemberUserId = nonMember.generatedMaps[0].id;
      await dbWalletRepo.insert({
        user: nonMember.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: admin,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.removeUser({
          actorUserId: Number(authPayload.sub),
          spaceId,
          userId: nonMemberUserId,
        }),
      ).rejects.toThrow('Member not found.');
    });
  });

  describe('removeSelf', () => {
    it('should remove the signer', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const { user: signerUser, authPayload } = await createSiweUser();
      const otherAdmin = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      await dbWalletRepo.insert({
        user: otherAdmin.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: otherAdmin.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      const signerMember = await dbMembersRepository.insert({
        user: signerUser,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      const signerMemberId = signerMember.identifiers[0].id;

      await expect(
        membersRepository.removeSelf({
          authPayload,
          spaceId,
        }),
      ).resolves.not.toThrow();

      await expect(
        dbMembersRepository.findOne({ where: { id: signerMemberId } }),
      ).resolves.toBeNull();
    });

    it('should remove self as OIDC user', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const memberName = nameBuilder();
      const { user: signerUser, authPayload } = await createOidcUser();
      const otherAdmin = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      await dbWalletRepo.insert({
        user: otherAdmin.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: otherAdmin.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      const signerMember = await dbMembersRepository.insert({
        user: signerUser,
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });
      const signerMemberId = signerMember.identifiers[0].id;

      await expect(
        membersRepository.removeSelf({
          authPayload,
          spaceId,
        }),
      ).resolves.not.toThrow();

      await expect(
        dbMembersRepository.findOne({ where: { id: signerMemberId } }),
      ).resolves.toBeNull();
    });

    it.each([
      ['SIWE', createSiweUser],
      ['OIDC', createOidcUser],
    ] as const)(
      'should remove the signer even if they are not an ACTIVE ADMIN (%s)',
      async (_label, createUser) => {
        const spaceName = nameBuilder();
        const memberName = nameBuilder();
        const adminName = nameBuilder();
        const { user: signerUser, authPayload } = await createUser();
        const admin = await dbUserRepo.insert({
          status: 'ACTIVE',
        });
        await dbWalletRepo.insert({
          user: admin.generatedMaps[0],
          address: getAddress(faker.finance.ethereumAddress()),
        });
        const space = await dbSpacesRepository.insert({
          name: spaceName,
          status: 'ACTIVE',
        });
        const spaceId = space.generatedMaps[0].id;
        await dbMembersRepository.insert({
          user: admin.generatedMaps[0],
          space: space.generatedMaps[0],
          name: adminName,
          role: 'ADMIN',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });
        const signerMember = await dbMembersRepository.insert({
          user: signerUser,
          space: space.generatedMaps[0],
          name: memberName,
          role: 'MEMBER',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });
        const signerMemberId = signerMember.identifiers[0].id;

        await expect(
          membersRepository.removeSelf({
            authPayload,
            spaceId,
          }),
        ).resolves.not.toThrow();

        await expect(
          dbMembersRepository.findOne({ where: { id: signerMemberId } }),
        ).resolves.toBeNull();
      },
    );

    it.each([
      ['SIWE', createSiweUser],
      ['OIDC', createOidcUser],
    ] as const)(
      'should keep the signer as a member of other spaces (%s)',
      async (_label, createUser) => {
        const space1Name = nameBuilder();
        const space2Name = faker.word.noun();
        const member1Name = nameBuilder();
        const member2Name = nameBuilder();
        const adminName = nameBuilder();
        const { user: signerUser, authPayload } = await createUser();
        const admin = await dbUserRepo.insert({
          status: 'ACTIVE',
        });
        await dbWalletRepo.insert({
          user: admin.generatedMaps[0],
          address: getAddress(faker.finance.ethereumAddress()),
        });
        const space1 = await dbSpacesRepository.insert({
          name: space1Name,
          status: 'ACTIVE',
        });
        const space2 = await dbSpacesRepository.insert({
          name: space2Name,
          status: 'ACTIVE',
        });
        const spaceId1 = space1.generatedMaps[0].id;

        // Add to first space
        await dbMembersRepository.insert({
          user: admin.generatedMaps[0],
          space: space1.generatedMaps[0],
          name: adminName,
          role: 'ADMIN',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });
        const signerMember1 = await dbMembersRepository.insert({
          user: signerUser,
          space: space1.generatedMaps[0],
          name: member1Name,
          role: 'MEMBER',
          status: 'ACTIVE',
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });
        const signerMemberId1 = signerMember1.identifiers[0].id;

        // Add to second space
        const signerMember2InvitedBy = faker.number.int({
          max: DB_MAX_SAFE_INTEGER,
        });
        const signerMember2 = await dbMembersRepository.insert({
          user: signerUser,
          space: space2.generatedMaps[0],
          name: member2Name,
          role: 'MEMBER',
          status: 'ACTIVE',
          invitedBy: signerMember2InvitedBy,
        });
        const signerMemberId2 = signerMember2.identifiers[0].id;

        await expect(
          membersRepository.removeSelf({
            authPayload,
            spaceId: spaceId1,
          }),
        ).resolves.not.toThrow();

        // Should be removed from first space
        await expect(
          dbMembersRepository.findOne({ where: { id: signerMemberId1 } }),
        ).resolves.toBeNull();

        // Should still be in second space
        await expect(
          dbMembersRepository.findOne({ where: { id: signerMemberId2 } }),
        ).resolves.toEqual({
          createdAt: expect.any(Date),
          id: signerMemberId2,
          name: member2Name,
          alias: null,
          role: 'MEMBER',
          status: 'ACTIVE',
          invitedBy: signerMember2InvitedBy,
          inviteExpiresAt: null,
          updatedAt: expect.any(Date),
        });
      },
    );

    it('should throw an error if the signer is the last ACTIVE ADMIN', async () => {
      const spaceName = nameBuilder();
      const signerMemberName = nameBuilder();
      const { user: signerUser, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: signerUser,
        space: space.generatedMaps[0],
        name: signerMemberName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.removeSelf({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow('Cannot remove last admin.');
    });

    it('should throw an error if the signer is not a member of the space', async () => {
      const spaceName = nameBuilder();
      const adminName = nameBuilder();
      const { authPayload } = await createSiweUser();
      const member = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      await dbWalletRepo.insert({
        user: member.generatedMaps[0],
        address: getAddress(faker.finance.ethereumAddress()),
      });
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      await dbMembersRepository.insert({
        user: member.generatedMaps[0],
        space: space.generatedMaps[0],
        name: adminName,
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.removeSelf({
          authPayload,
          spaceId,
        }),
      ).rejects.toThrow('Member not found.');
    });
  });

  describe('updateAlias', () => {
    it('should add an alias for the authenticated user', async () => {
      const spaceName = nameBuilder();
      const memberName = nameBuilder();
      const newAlias = nameBuilder();

      const { user, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      const member = await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: 'MEMBER',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.updateAlias({
          authPayload,
          spaceId,
          alias: newAlias,
        }),
      ).resolves.toBeUndefined();

      const updatedMember = await dbMembersRepository.findOneOrFail({
        where: { id: member.identifiers[0].id },
      });
      expect(updatedMember.alias).toBe(newAlias);
    });

    it.each([['INVITED'], ['DECLINED']] as const)(
      'should throw ForbiddenException for a %s membership',
      async (status) => {
        const { user, authPayload } = await createSiweUser();
        const space = await dbSpacesRepository.insert({
          name: nameBuilder(),
          status: 'ACTIVE',
        });
        const spaceId = space.generatedMaps[0].id;
        const member = await dbMembersRepository.insert({
          user,
          space: space.generatedMaps[0],
          name: nameBuilder(),
          role: 'MEMBER',
          status,
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
          inviteExpiresAt: status === 'INVITED' ? faker.date.future() : null,
        });

        await expect(
          membersRepository.updateAlias({
            authPayload,
            spaceId,
            alias: nameBuilder(),
          }),
        ).rejects.toThrow(
          new ForbiddenException(
            'The user is not an active member of the workspace.',
          ),
        );

        const unchangedMember = await dbMembersRepository.findOneOrFail({
          where: { id: member.identifiers[0].id },
        });
        expect(unchangedMember.alias).toBeNull();
      },
    );

    it('should add an alias for OIDC user', async () => {
      const spaceName = nameBuilder();
      const memberName = nameBuilder();
      const newAlias = nameBuilder();

      const { user, authPayload } = await createOidcUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;
      const member = await dbMembersRepository.insert({
        user,
        space: space.generatedMaps[0],
        name: memberName,
        role: 'MEMBER',
        status: 'ACTIVE',
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.updateAlias({
          authPayload,
          spaceId,
          alias: newAlias,
        }),
      ).resolves.toBeUndefined();

      const updatedMember = await dbMembersRepository.findOneOrFail({
        where: { id: member.identifiers[0].id },
      });
      expect(updatedMember.alias).toBe(newAlias);
    });

    it.each([
      ['SIWE', createSiweUser],
      ['OIDC', createOidcUser],
    ] as const)(
      'should update alias from one value to another (%s)',
      async (_label, createUser) => {
        const spaceName = nameBuilder();
        const memberName = nameBuilder();
        const newAlias = nameBuilder();

        const { user, authPayload } = await createUser();
        const space = await dbSpacesRepository.insert({
          name: spaceName,
          status: 'ACTIVE',
        });
        const spaceId = space.generatedMaps[0].id;
        const member = await dbMembersRepository.insert({
          user,
          space: space.generatedMaps[0],
          name: memberName,
          role: 'MEMBER',
          status: 'ACTIVE',
          alias: nameBuilder(),
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });

        await expect(
          membersRepository.updateAlias({
            authPayload,
            spaceId,
            alias: newAlias,
          }),
        ).resolves.toBeUndefined();

        const updatedMember = await dbMembersRepository.findOneOrFail({
          where: { id: member.identifiers[0].id },
        });
        expect(updatedMember.alias).toBe(newAlias);
      },
    );

    it.each([
      ['SIWE', createSiweUser],
      ['OIDC', createOidcUser],
    ] as const)(
      'should update alias to null (%s)',
      async (_label, createUser) => {
        const spaceName = nameBuilder();
        const memberName = nameBuilder();

        const { user, authPayload } = await createUser();
        const space = await dbSpacesRepository.insert({
          name: spaceName,
          status: 'ACTIVE',
        });
        const spaceId = space.generatedMaps[0].id;
        const member = await dbMembersRepository.insert({
          user,
          space: space.generatedMaps[0],
          name: memberName,
          role: 'MEMBER',
          status: 'ACTIVE',
          alias: nameBuilder(),
          invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
        });

        await expect(
          membersRepository.updateAlias({
            authPayload,
            spaceId,
            alias: null,
          }),
        ).resolves.toBeUndefined();

        const updatedMember = await dbMembersRepository.findOneOrFail({
          where: { id: member.identifiers[0].id },
        });
        expect(updatedMember.alias).toBeNull();
      },
    );

    it('should throw NotFoundException if signer is not a member of the space', async () => {
      const spaceName = nameBuilder();
      const memberName = nameBuilder();
      const newAlias = nameBuilder();

      const { authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;

      const otherUser = await dbUserRepo.insert({
        status: 'ACTIVE',
      });
      await dbMembersRepository.insert({
        user: otherUser.generatedMaps[0],
        space: space.generatedMaps[0],
        name: memberName,
        role: 'ADMIN',
        status: 'ACTIVE',
        alias: null,
        invitedBy: faker.number.int({ max: DB_MAX_SAFE_INTEGER }),
      });

      await expect(
        membersRepository.updateAlias({
          authPayload,
          spaceId,
          alias: newAlias,
        }),
      ).rejects.toThrow('Member not found.');
    });

    it('should throw UnauthorizedException if signer address is not provided', async () => {
      const spaceName = nameBuilder();
      const newAlias = nameBuilder();

      const space = await dbSpacesRepository.insert({
        name: spaceName,
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id;

      await expect(
        membersRepository.updateAlias({
          authPayload: new AuthPayload(),
          spaceId,
          alias: newAlias,
        }),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('email decryption', () => {
    // Repositories wired with the fake-encrypting crypto double, so invited
    // users' emails land in the database as `kms:v1:` ciphertext and read
    // paths must decrypt them.
    let encryptingMembersRepository: MembersRepository;
    let encryptingUserProvisioningRepository: MockedObject<IUserProvisioningRepository>;

    beforeEach(() => {
      encryptingUserProvisioningRepository =
        createMockUserProvisioningRepository();
      const userEncryptionService = createEncryptingMockUserEncryptionService();
      encryptingMembersRepository = new MembersRepository(
        postgresDatabaseService,
        new UsersRepository(
          postgresDatabaseService,
          new WalletsRepository(
            postgresDatabaseService,
            createMockWalletEncryptionService(),
          ),
          createMockSpaceAuditRepository(),
          userEncryptionService,
          createMockWalletEncryptionService(),
          createMockUserProvisioningRepository(),
          mockLoggingService,
        ),
        new SpacesRepository(
          postgresDatabaseService,
          mockConfigurationService,
          createMockSpaceAuditRepository(),
          createMockSpaceEncryptionService(),
          createMockMemberEncryptionService(),
        ),
        createMockSpaceAuditRepository(),
        new WalletsRepository(
          postgresDatabaseService,
          createMockWalletEncryptionService(),
        ),
        userEncryptionService,
        createMockWalletEncryptionService(),
        createMockMemberEncryptionService(),
        mockLoggingService,
        encryptingUserProvisioningRepository,
      );
    });

    /**
     * Creates a space with an ACTIVE admin, then invites a user by email
     * through the encrypting repository, returning both the plaintext invite
     * email and the invited user id, with the stored row asserted to be
     * ciphertext.
     */
    async function inviteMemberWithEncryptedEmail(): Promise<{
      spaceId: Space['id'];
      adminAuthPayload: AuthPayload;
      inviteEmail: EmailAddress;
      invitedUserId: number;
    }> {
      const { user: owner, authPayload } = await createSiweUser();
      const space = await dbSpacesRepository.insert({
        name: nameBuilder(),
        status: 'ACTIVE',
      });
      const spaceId = space.generatedMaps[0].id as Space['id'];
      await dbMembersRepository.insert({
        user: owner,
        space: space.generatedMaps[0],
        name: nameBuilder(),
        role: 'ADMIN',
        status: 'ACTIVE',
        invitedBy: null,
      });
      const inviteEmail = EmailAddressSchema.parse(faker.internet.email());

      const invitations = await encryptingMembersRepository.inviteUsers({
        actorUserId: Number(authPayload.sub),
        spaceId,
        users: [
          {
            type: InviteType.Email,
            email: inviteEmail,
            role: 'MEMBER',
            name: nameBuilder(),
          },
        ],
        inviteExpiresAt: faker.date.future(),
      });
      const invitedUserId = invitations[0].userId;

      // Sanity: the value at rest is ciphertext, not the plaintext email.
      const storedUser = await dbUserRepo.findOneOrFail({
        where: { id: invitedUserId },
      });
      expect(storedUser.email).toMatch(/^kms:v1:/);

      return {
        spaceId,
        adminAuthPayload: authPayload,
        inviteEmail,
        invitedUserId,
      };
    }

    it('should not provision an invitee whose encrypted email has a user', async () => {
      const { spaceId, adminAuthPayload, inviteEmail, invitedUserId } =
        await inviteMemberWithEncryptedEmail();

      const [reinvitation] = await encryptingMembersRepository.inviteUsers({
        actorUserId: Number(adminAuthPayload.sub),
        spaceId,
        users: [emailInviteUserDtoBuilder().with('email', inviteEmail).build()],
        inviteExpiresAt: faker.date.future(),
      });

      expect(reinvitation.userId).toBe(invitedUserId);
      // By the first invite only.
      expect(
        encryptingUserProvisioningRepository.provision,
      ).toHaveBeenCalledExactlyOnceWith({ email: inviteEmail });
    });

    it('should return decrypted member emails from findAuthorizedMembersOrFail', async () => {
      const { spaceId, adminAuthPayload, inviteEmail, invitedUserId } =
        await inviteMemberWithEncryptedEmail();

      const members =
        await encryptingMembersRepository.findAuthorizedMembersOrFail({
          authPayload: adminAuthPayload,
          spaceId,
        });

      const invited = members.find(
        (member) => member.user.id === invitedUserId,
      );
      expect(invited?.user.email).toBe(inviteEmail);
    });

    it('should return the decrypted email for a pending caller own row', async () => {
      const { spaceId, inviteEmail, invitedUserId } =
        await inviteMemberWithEncryptedEmail();
      const invitedAuthPayload = new AuthPayload(
        oidcAuthPayloadDtoBuilder().with('sub', String(invitedUserId)).build(),
      );

      const [own] =
        await encryptingMembersRepository.findAuthorizedMembersOrFail({
          authPayload: invitedAuthPayload,
          spaceId,
        });

      expect(own.user.email).toBe(inviteEmail);
    });

    it('should return the decrypted email from findSelfMembershipOrFail', async () => {
      const { spaceId, inviteEmail, invitedUserId } =
        await inviteMemberWithEncryptedEmail();
      const invitedAuthPayload = new AuthPayload(
        oidcAuthPayloadDtoBuilder().with('sub', String(invitedUserId)).build(),
      );

      const member = await encryptingMembersRepository.findSelfMembershipOrFail(
        {
          authPayload: invitedAuthPayload,
          spaceId,
        },
      );

      expect(member.user.email).toBe(inviteEmail);
    });

    it('should return decrypted emails from findOneOrFail with the user relation', async () => {
      const { spaceId, inviteEmail, invitedUserId } =
        await inviteMemberWithEncryptedEmail();

      const member = await encryptingMembersRepository.findOneOrFail(
        { user: { id: invitedUserId }, space: { id: spaceId } },
        { user: true },
      );

      expect(member.user.email).toBe(inviteEmail);
    });
  });

  async function createSiweUser(
    opts: { status?: 'ACTIVE' | 'PENDING' } = {},
  ): Promise<{
    userId: number;
    user: Record<string, unknown>;
    authPayload: AuthPayload;
    authPayloadDto: ReturnType<
      ReturnType<typeof siweAuthPayloadDtoBuilder>['build']
    >;
  }> {
    const user = await dbUserRepo.insert({
      status: opts.status ?? 'ACTIVE',
    });
    const userId = user.generatedMaps[0].id as number;
    const authPayloadDto = siweAuthPayloadDtoBuilder()
      .with('sub', userId.toString())
      .build();
    await dbWalletRepo.insert({
      user: user.generatedMaps[0],
      address: authPayloadDto.signer_address,
    });
    return {
      userId,
      user: user.generatedMaps[0],
      authPayload: new AuthPayload(authPayloadDto),
      authPayloadDto,
    };
  }

  async function createOidcUser(
    opts: { status?: 'ACTIVE' | 'PENDING' } = {},
  ): Promise<{
    userId: number;
    user: Record<string, unknown>;
    authPayload: AuthPayload;
  }> {
    const user = await dbUserRepo.insert({
      status: opts.status ?? 'ACTIVE',
    });
    const userId = user.generatedMaps[0].id as number;
    const authPayloadDto = oidcAuthPayloadDtoBuilder()
      .with('sub', userId.toString())
      .build();
    return {
      userId,
      user: user.generatedMaps[0],
      authPayload: new AuthPayload(authPayloadDto),
    };
  }
});
