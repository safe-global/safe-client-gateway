// SPDX-License-Identifier: FSL-1.1-MIT

import {
  DecryptCommand,
  GenerateDataKeyCommand,
  KMSClient,
} from '@aws-sdk/client-kms';
import { faker } from '@faker-js/faker';
import {
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { mockClient } from 'aws-sdk-client-mock';
import { DataSource, type Repository } from 'typeorm';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { AwsKmsService } from '#/datasources/kms/aws-kms.service';
import { INDEX_KEY_LENGTH } from '#/datasources/kms/encryption.constants';
import { KmsEncryptionService } from '#/datasources/kms/kms-encryption.service';
import { DB_MAX_SAFE_INTEGER } from '#/domain/common/constants';
import { getStringEnumKeys } from '#/domain/common/utils/enum';
import type { ILoggingService } from '#/logging/logging.interface';
import {
  oidcAuthPayloadDtoBuilder,
  siweAuthPayloadDtoBuilder,
} from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { SpaceSafe } from '#/modules/spaces/datasources/safes/entities/space-safes.entity.db';
import { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { createMockSpaceAuditRepository } from '#/modules/spaces/domain/audit/__tests__/space-audit.repository.mock';
import type { ISpaceAuditRepository } from '#/modules/spaces/domain/audit/space-audit.repository.interface';
import { AccountAuthorizationChallenge } from '#/modules/users/datasources/entities/account-authorization-challenge.entity.db';
import { Member } from '#/modules/users/datasources/entities/member.entity.db';
import { User } from '#/modules/users/datasources/entities/users.entity.db';
import { createMockUserEncryptionService } from '#/modules/users/domain/__tests__/user-encryption.service.mock';
import type { AccountAuthorization } from '#/modules/users/domain/entities/account-authorization-challenge.entity';
import { UserStatus } from '#/modules/users/domain/entities/user.entity';
import { AccountAuthorizationRequiredError } from '#/modules/users/domain/errors/account-authorization-required.error';
import { UserEmailAlreadyInUseError } from '#/modules/users/domain/errors/user-email-already-in-use.error';
import { UserEncryptionService } from '#/modules/users/domain/user-encryption.service';
import { UsersRepository } from '#/modules/users/domain/users.repository';
import { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';
import { createMockWalletEncryptionService } from '#/modules/wallets/domain/__tests__/wallet-encryption.service.mock';
import { WalletsRepository } from '#/modules/wallets/domain/wallets.repository';
import { fakeEmailAddress } from '#/validation/entities/schemas/__tests__/email-address.builder';
import type { EmailAddress } from '#/validation/entities/schemas/email-address.schema';

const mockLoggingService = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>;

const UserStatusKeys = getStringEnumKeys(UserStatus);

describe('UsersRepository', () => {
  let postgresDatabaseService: PostgresDatabaseService;
  let usersRepository: UsersRepository;
  let spaceAuditRepository: MockedObject<ISpaceAuditRepository>;

  const testDatabaseName = faker.string.alpha({
    length: 10,
    casing: 'lower',
  });
  const testConfiguration = configuration();
  const oidcAuthorization: AccountAuthorization = { method: 'oidc' };

  const insertSiweUser = async (): Promise<{
    userId: User['id'];
    authPayload: AuthPayload;
    walletRepository: Repository<Wallet>;
  }> => {
    const userInsertResult = await dataSource
      .getRepository(User)
      .insert({ status: faker.helpers.arrayElement(UserStatusKeys) });
    const userId = userInsertResult.identifiers[0].id as User['id'];
    const authPayloadDto = siweAuthPayloadDtoBuilder()
      .with('sub', String(userId))
      .build();
    const walletRepository = dataSource.getRepository(Wallet);
    await walletRepository.insert({
      user: { id: userId },
      address: authPayloadDto.signer_address,
    });
    return {
      userId,
      authPayload: new AuthPayload(authPayloadDto),
      walletRepository,
    };
  };

  const approve = async (
    expiresAt: Date = faker.date.soon(),
  ): Promise<{ method: 'siwe'; binding: string }> => {
    const binding = faker.string.hexadecimal({
      length: 64,
      prefix: '',
      casing: 'lower',
    });
    await usersRepository.storeAccountAuthorization(binding, expiresAt);
    return { method: 'siwe', binding };
  };

  const dataSource = new DataSource({
    ...postgresConfig({
      ...testConfiguration.db.connection.postgres,
      type: 'postgres',
      database: testDatabaseName,
    }),
    migrationsTableName: testConfiguration.db.orm.migrationsTableName,
    entities: [
      AccountAuthorizationChallenge,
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

    spaceAuditRepository = createMockSpaceAuditRepository();
    usersRepository = new UsersRepository(
      postgresDatabaseService,
      new WalletsRepository(
        postgresDatabaseService,
        createMockWalletEncryptionService(),
      ),
      spaceAuditRepository,
      createMockUserEncryptionService(),
      createMockWalletEncryptionService(),
    );
  });

  afterEach(async () => {
    vi.resetAllMocks();

    const dbWalletRepository = dataSource.getRepository(Wallet);
    const dbUserRepository = dataSource.getRepository(User);
    const dbSpaceRepository = dataSource.getRepository(Space);

    await dbWalletRepository.createQueryBuilder().delete().execute();
    await dbUserRepository.createQueryBuilder().delete().execute();
    await dbSpaceRepository.createQueryBuilder().delete().execute();
  });

  afterAll(async () => {
    await postgresDatabaseService.getDataSource().dropDatabase();
    await postgresDatabaseService.destroyDatabaseConnection();
  });

  // As the triggers are set on the database level, Jest's fake timers are not accurate
  describe('createdAt/updatedAt', () => {
    it('should set createdAt and updatedAt when creating a User', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const before = Date.now();
      const user = await dbUserRepository.insert({
        status: faker.helpers.arrayElement(UserStatusKeys),
      });

      const after = Date.now();

      const createdAt = user.generatedMaps[0].createdAt;
      const updatedAt = user.generatedMaps[0].updatedAt;

      if (!(createdAt instanceof Date && updatedAt instanceof Date)) {
        throw new Error('createdAt and/or updatedAt is not a Date');
      }

      expect(createdAt).toEqual(updatedAt);

      expect(createdAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(createdAt.getTime()).toBeLessThanOrEqual(after);

      expect(updatedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(updatedAt.getTime()).toBeLessThanOrEqual(after);
    });

    it('should update updatedAt when updating a User', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const prevUser = await dbUserRepository.insert({
        status: 'PENDING',
      });
      const userId = prevUser.identifiers[0].id as User['id'];
      await dbUserRepository.update(userId, {
        status: 'ACTIVE',
      });
      const updatedUser = await dbUserRepository.findOneOrFail({
        where: { id: userId },
      });

      const prevUpdatedAt = prevUser.generatedMaps[0].updatedAt;

      if (!(prevUpdatedAt instanceof Date)) {
        throw new Error('prevUpdatedAt is not a Date');
      }

      expect(prevUpdatedAt.getTime()).toBeLessThanOrEqual(
        updatedUser.updatedAt.getTime(),
      );
    });
  });

  describe('findOneOrFail', () => {
    it('should return a user by ID', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const userInsertResult = await dbUserRepository.insert({
        status: 'ACTIVE',
      });
      const userId = userInsertResult.identifiers[0].id as number;

      const user = await usersRepository.findOneOrFail({ id: userId });

      expect(user.id).toBe(userId);
      expect(user.status).toBe('ACTIVE');
    });

    it('should throw NotFoundException for non-existent user', async () => {
      await expect(
        usersRepository.findOneOrFail({
          id: faker.number.int({ min: 999999, max: DB_MAX_SAFE_INTEGER }),
        }),
      ).rejects.toThrow(new NotFoundException('User not found.'));
    });
  });

  describe('createWithWallet', () => {
    it('should insert a new user and a linked wallet', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const status = faker.helpers.arrayElement(UserStatusKeys);

      await usersRepository.createWithWallet({ status, authPayload });

      const wallet = await dbWalletRepository.findOneOrFail({
        where: { address: authPayload.signer_address },
        relations: { user: true },
      });

      expect(wallet).toEqual({
        address: authPayload.signer_address,
        addressIndex: null,
        createdAt: expect.any(Date),
        id: wallet.id,
        updatedAt: expect.any(Date),
        user: {
          createdAt: expect.any(Date),
          email: null,
          emailIndex: null,
          extUserId: null,
          id: wallet.user.id,
          status,
          updatedAt: expect.any(Date),
        },
      });
    });

    it('should throw an error if the wallet already exists', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const status = faker.helpers.arrayElement(UserStatusKeys);

      await usersRepository.createWithWallet({ status, authPayload });

      await expect(
        usersRepository.createWithWallet({ status, authPayload }),
      ).rejects.toThrow(
        `A wallet with the same address already exists. Wallet=${authPayload.signer_address}`,
      );
    });

    it('should throw if an incorrect UserStatus is provided', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const status = faker.string.alpha() as unknown as keyof typeof UserStatus;

      await expect(
        usersRepository.createWithWallet({ status, authPayload }),
      ).rejects.toThrow(`Invalid enum key: ${status}`);
    });

    it('should throw if an invalid wallet address is provided', async () => {
      const signerAddress = faker.string.hexadecimal({
        length: { min: 41, max: 41 },
      });
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', signerAddress as Address)
        .build();
      const authPayload = new AuthPayload(authPayloadDto);
      const status = faker.helpers.arrayElement(UserStatusKeys);

      await expect(
        usersRepository.createWithWallet({ status, authPayload }),
      ).rejects.toThrow(new RegExp(`^Address "${signerAddress}" is invalid.`));
    });

    it('should checksum the inserted wallet address', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const nonChecksummedAddress = faker.finance
        .ethereumAddress()
        .toLowerCase();
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', nonChecksummedAddress as Address)
        .build();
      const authPayload = new AuthPayload(authPayloadDto);
      const status = faker.helpers.arrayElement(UserStatusKeys);

      await usersRepository.createWithWallet({ status, authPayload });

      const wallet = await dbWalletRepository.findOneOrFail({
        where: { address: authPayload.signer_address },
      });

      expect(wallet).toStrictEqual(
        expect.objectContaining({
          address: getAddress(nonChecksummedAddress),
        }),
      );
    });
  });

  describe('create', () => {
    it('should insert a new user', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const status = faker.helpers.arrayElement(UserStatusKeys);

      const userId = await postgresDatabaseService.transaction(
        async (entityManager) => {
          return await usersRepository.create(status, entityManager);
        },
      );

      const users = await dbUserRepository.find({ where: { id: userId } });

      expect(users).toEqual([
        {
          createdAt: expect.any(Date),
          email: null,
          emailIndex: null,
          extUserId: null,
          id: users[0].id,
          status,
          updatedAt: expect.any(Date),
        },
      ]);
    });

    it('should throw if an incorrect UserStatus is provided', async () => {
      const status = faker.string.alpha() as unknown as keyof typeof UserStatus;

      await expect(
        postgresDatabaseService.transaction(async (entityManager) => {
          await usersRepository.create(status, entityManager);
        }),
      ).rejects.toThrow(`Invalid enum key: ${status}`);
    });
  });

  describe('getWithWallets', () => {
    it('should return a user with their wallets', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const dbUserRepository = dataSource.getRepository(User);
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({
        status,
      });
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('sub', (userInsertResult.identifiers[0].id as number).toString())
        .build();
      const authPayload = new AuthPayload(authPayloadDto);
      await dbWalletRepository.insert({
        user: {
          id: userInsertResult.identifiers[0].id,
        },
        address: authPayloadDto.signer_address,
      });
      const wallet = await dbWalletRepository.findOneOrFail({
        where: { address: authPayload.signer_address },
        relations: { user: true },
      });

      await expect(
        usersRepository.getWithWallets(authPayload),
      ).resolves.toEqual({
        id: wallet.user.id,
        status,
        wallets: [
          {
            id: wallet.id,
            address: authPayload.signer_address,
          },
        ],
      });
    });

    it('should find by non-checksummed address', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const dbUserRepository = dataSource.getRepository(User);
      const nonChecksummedAddress = faker.finance
        .ethereumAddress()
        .toLowerCase() as Address;
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({
        status,
      });
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', nonChecksummedAddress)
        .with('sub', (userInsertResult.identifiers[0].id as number).toString())
        .build();
      const authPayload = new AuthPayload(authPayloadDto);
      await dbWalletRepository.insert({
        user: {
          id: userInsertResult.identifiers[0].id,
        },
        address: authPayloadDto.signer_address,
      });
      const wallet = await dbWalletRepository.findOneOrFail({
        where: { address: nonChecksummedAddress },
        relations: { user: true },
      });

      await expect(
        usersRepository.getWithWallets(authPayload),
      ).resolves.toEqual({
        id: wallet.user.id,
        status,
        wallets: [
          {
            id: wallet.id,
            address: getAddress(nonChecksummedAddress),
          },
        ],
      });
    });

    it('should return wallets linked to an OIDC user', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({ status });
      const userId = userInsertResult.identifiers[0].id as number;
      const authPayloadDto = oidcAuthPayloadDtoBuilder()
        .with('sub', userId.toString())
        .build();
      const authPayload = new AuthPayload(authPayloadDto);
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const walletInsertResult = await dbWalletRepository.insert({
        user: { id: userId },
        address: walletAddress,
      });
      const walletId = walletInsertResult.identifiers[0].id;

      await expect(
        usersRepository.getWithWallets(authPayload),
      ).resolves.toEqual({
        id: userId,
        status,
        wallets: [
          {
            id: walletId,
            address: walletAddress,
          },
        ],
      });
    });

    it('should return user with empty wallets for OIDC user', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({ status });
      const userId = userInsertResult.identifiers[0].id as number;
      const authPayloadDto = oidcAuthPayloadDtoBuilder()
        .with('sub', userId.toString())
        .build();
      const authPayload = new AuthPayload(authPayloadDto);

      await expect(
        usersRepository.getWithWallets(authPayload),
      ).resolves.toEqual({
        id: userId,
        status,
        wallets: [],
      });
    });
  });

  describe('addWalletToUser', () => {
    it('should add a wallet to a user', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const dbUserRepository = dataSource.getRepository(User);
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({
        status,
      });
      await dbWalletRepository.insert({
        user: {
          id: userInsertResult.identifiers[0].id,
        },
        address: authPayloadDto.signer_address,
      });

      const authPayload = new AuthPayload({
        ...authPayloadDto,
        sub: String(userInsertResult.identifiers[0].id),
      });
      await usersRepository.addWalletToUser({
        authorization: await approve(),
        authPayload,
        walletAddress,
      });

      const wallet = await dbWalletRepository.findOneOrFail({
        where: { address: walletAddress },
        relations: { user: true },
      });
      expect(wallet).toEqual({
        address: walletAddress,
        addressIndex: null,
        createdAt: expect.any(Date),
        id: wallet.id,
        updatedAt: expect.any(Date),
        user: {
          createdAt: expect.any(Date),
          email: null,
          emailIndex: null,
          extUserId: null,
          id: wallet.user.id,
          status,
          updatedAt: expect.any(Date),
        },
      });
    });

    it('should throw if the user wallet already exists', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const dbUserRepository = dataSource.getRepository(User);
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({
        status,
      });

      await dbWalletRepository.insert({
        user: {
          id: userInsertResult.identifiers[0].id,
        },
        address: authPayloadDto.signer_address,
      });

      await expect(
        usersRepository.addWalletToUser({
          authorization: await approve(),
          authPayload,
          walletAddress: authPayloadDto.signer_address,
        }),
      ).rejects.toThrow(
        `A wallet with the same address already exists. Wallet=${authPayloadDto.signer_address}`,
      );
    });

    it('should throw if an invalid wallet address is provided', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const walletAddress = faker.string.hexadecimal({
        length: { min: 41, max: 41 },
      });
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const authPayload = new AuthPayload(authPayloadDto);
      const status = faker.helpers.arrayElement(UserStatusKeys);
      await dbUserRepository.insert({ status });

      await expect(
        usersRepository.addWalletToUser({
          authorization: await approve(),
          authPayload,
          walletAddress: walletAddress as Address,
        }),
      ).rejects.toThrow(new RegExp(`^Address "${walletAddress}" is invalid.`));
    });

    it('should checksum the inserted wallet address', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const dbUserRepository = dataSource.getRepository(User);
      const nonChecksummedAddress = faker.finance
        .ethereumAddress()
        .toLowerCase();
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({
        status,
      });
      await dbWalletRepository.insert({
        user: {
          id: userInsertResult.identifiers[0].id,
        },
        address: authPayloadDto.signer_address,
      });

      const authPayload = new AuthPayload({
        ...authPayloadDto,
        sub: String(userInsertResult.identifiers[0].id),
      });
      await usersRepository.addWalletToUser({
        authorization: await approve(),
        authPayload,
        walletAddress: nonChecksummedAddress as Address,
      });

      const wallet = await dbWalletRepository.findOneOrFail({
        where: { address: getAddress(nonChecksummedAddress) },
        relations: { user: true },
      });
      expect(wallet).toStrictEqual(
        expect.objectContaining({
          address: getAddress(nonChecksummedAddress),
        }),
      );
    });
    it('should reject an expired approval that is still stored', async () => {
      const { authPayload, walletRepository } = await insertSiweUser();

      await expect(
        usersRepository.addWalletToUser({
          authorization: await approve(faker.date.recent()),
          authPayload,
          walletAddress: getAddress(faker.finance.ethereumAddress()),
        }),
      ).rejects.toThrow(AccountAuthorizationRequiredError);

      await expect(walletRepository.find()).resolves.toHaveLength(1);
    });

    it('should reject a replayed approval', async () => {
      const { authPayload, walletRepository } = await insertSiweUser();
      const authorization = await approve();
      await usersRepository.addWalletToUser({
        authorization,
        authPayload,
        walletAddress: getAddress(faker.finance.ethereumAddress()),
      });

      await expect(
        usersRepository.addWalletToUser({
          authorization,
          authPayload,
          walletAddress: getAddress(faker.finance.ethereumAddress()),
        }),
      ).rejects.toThrow(AccountAuthorizationRequiredError);

      await expect(walletRepository.find()).resolves.toHaveLength(2);
    });

    it('should throw if the signer is not linked to the account', async () => {
      const { userId, walletRepository } = await insertSiweUser();
      const unlinkedSigner = new AuthPayload(
        siweAuthPayloadDtoBuilder().with('sub', String(userId)).build(),
      );

      await expect(
        usersRepository.addWalletToUser({
          authorization: await approve(),
          authPayload: unlinkedSigner,
          walletAddress: getAddress(faker.finance.ethereumAddress()),
        }),
      ).rejects.toThrow(new NotFoundException('User not found.'));

      await expect(walletRepository.find()).resolves.toHaveLength(1);
    });
  });

  describe('activateIfPending', () => {
    it('should activate a PENDING user', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const userInsertResult = await dbUserRepository.insert({
        status: 'PENDING',
      });
      const userId = userInsertResult.identifiers[0].id as number;

      await usersRepository.activateIfPending(userId);

      const user = await dbUserRepository.findOneBy({ id: userId });
      expect(user?.status).toBe('ACTIVE');
    });

    it('should not change an already ACTIVE user', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const userInsertResult = await dbUserRepository.insert({
        status: 'ACTIVE',
      });
      const userId = userInsertResult.identifiers[0].id as number;

      await usersRepository.activateIfPending(userId);

      const user = await dbUserRepository.findOneBy({ id: userId });
      expect(user?.status).toBe('ACTIVE');
    });

    it('should not throw for non-existent userId', async () => {
      await expect(
        usersRepository.activateIfPending(999999),
      ).resolves.toBeUndefined();
    });
  });

  describe('deleteExpiredAccountAuthorizations', () => {
    it('should delete only expired approvals', async () => {
      const expired = await approve(faker.date.recent());
      const live = await approve();

      await usersRepository.deleteExpiredAccountAuthorizations();

      await expect(
        usersRepository.getAccountAuthorizationExpiration(expired.binding),
      ).resolves.toBeUndefined();
      await expect(
        usersRepository.getAccountAuthorizationExpiration(live.binding),
      ).resolves.toEqual(expect.any(Date));
    });
  });

  describe('delete', () => {
    const insertUser = async (): Promise<User['id']> => {
      const result = await dataSource.getRepository(User).insert({
        status: faker.helpers.arrayElement(UserStatusKeys),
      });
      return result.identifiers[0].id as User['id'];
    };

    const insertSpace = async (): Promise<Space['id']> => {
      const result = await dataSource.getRepository(Space).insert({
        name: faker.word.noun(),
        status: 'ACTIVE',
      });
      return result.identifiers[0].id as Space['id'];
    };

    const insertMember = async (args: {
      userId: User['id'];
      spaceId: Space['id'];
      role: Member['role'];
      status: Member['status'];
    }): Promise<void> => {
      await dataSource.getRepository(Member).insert({
        user: { id: args.userId },
        space: { id: args.spaceId },
        name: faker.person.firstName(),
        role: args.role,
        status: args.status,
        invitedBy: null,
      });
    };

    const authPayloadFor = (userId: User['id']): AuthPayload =>
      new AuthPayload(
        oidcAuthPayloadDtoBuilder().with('sub', userId.toString()).build(),
      );

    const siweAuthPayloadFor = async (
      userId: User['id'],
    ): Promise<AuthPayload> => {
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('sub', userId.toString())
        .build();
      await dataSource.getRepository(Wallet).insert({
        user: { id: userId },
        address: authPayloadDto.signer_address,
      });
      return new AuthPayload(authPayloadDto);
    };

    it('should delete a user and their wallets', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const dbUserRepository = dataSource.getRepository(User);
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({
        status,
      });
      const userId = userInsertResult.identifiers[0].id as number;
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('sub', userId.toString())
        .build();
      const authPayload = new AuthPayload(authPayloadDto);
      await dbWalletRepository.insert({
        user: {
          id: userId,
        },
        address: authPayloadDto.signer_address,
      });
      await dbWalletRepository.insert({
        user: {
          id: userId,
        },
        address: walletAddress,
      });
      await expect(dbWalletRepository.find()).resolves.toHaveLength(2);

      await usersRepository.delete(authPayload, await approve());

      await expect(dbUserRepository.find()).resolves.toEqual([]);
      await expect(dbWalletRepository.find()).resolves.toEqual([]);
    });

    it('should delete OIDC user', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({ status });
      const userId = userInsertResult.identifiers[0].id as number;
      const authPayloadDto = oidcAuthPayloadDtoBuilder()
        .with('sub', userId.toString())
        .build();
      const authPayload = new AuthPayload(authPayloadDto);

      await usersRepository.delete(authPayload, oidcAuthorization);

      await expect(dbUserRepository.find()).resolves.toEqual([]);
    });

    it('should not delete a user who is the sole active admin of a space', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbMemberRepository = dataSource.getRepository(Member);
      const userId = await insertUser();
      const spaceId = await insertSpace();
      await insertMember({ userId, spaceId, role: 'ADMIN', status: 'ACTIVE' });

      await expect(
        usersRepository.delete(authPayloadFor(userId), oidcAuthorization),
      ).rejects.toThrow(
        new ConflictException(
          'Cannot delete account while last admin of a workspace.',
        ),
      );

      await expect(dbUserRepository.find()).resolves.toHaveLength(1);
      await expect(dbMemberRepository.find()).resolves.toHaveLength(1);
      expect(spaceAuditRepository.record).not.toHaveBeenCalled();
    });

    it('should keep the approval when the deletion rolls back', async () => {
      const userId = await insertUser();
      const authPayload = await siweAuthPayloadFor(userId);
      const spaceId = await insertSpace();
      await insertMember({ userId, spaceId, role: 'ADMIN', status: 'ACTIVE' });
      const expiresAt = faker.date.soon();
      const authorization = await approve(expiresAt);

      await expect(
        usersRepository.delete(authPayload, authorization),
      ).rejects.toThrow(ConflictException);

      await expect(
        usersRepository.getAccountAuthorizationExpiration(
          authorization.binding,
        ),
      ).resolves.toEqual(expiresAt);
    });

    it('should reject an expired approval that is still stored', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const userId = await insertUser();
      const authPayload = await siweAuthPayloadFor(userId);
      const authorization = await approve(faker.date.recent());

      await expect(
        usersRepository.delete(authPayload, authorization),
      ).rejects.toThrow(AccountAuthorizationRequiredError);

      await expect(dbUserRepository.find()).resolves.toHaveLength(1);
    });

    it('should not delete the account for a signer that is no longer linked', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const userId = await insertUser();
      const unlinkedSigner = new AuthPayload(
        siweAuthPayloadDtoBuilder().with('sub', String(userId)).build(),
      );

      await expect(
        usersRepository.delete(unlinkedSigner, await approve()),
      ).rejects.toThrow(new NotFoundException('User not found.'));

      await expect(dbUserRepository.find()).resolves.toHaveLength(1);
    });

    it('should reject an OIDC authorization for a SIWE session', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const userId = await insertUser();
      const authPayload = await siweAuthPayloadFor(userId);

      await expect(
        usersRepository.delete(authPayload, oidcAuthorization),
      ).rejects.toThrow(AccountAuthorizationRequiredError);

      await expect(dbUserRepository.find()).resolves.toHaveLength(1);
    });

    it('should delete a user who shares a space with another active admin', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbMemberRepository = dataSource.getRepository(Member);
      const userId = await insertUser();
      const coAdminUserId = await insertUser();
      const spaceId = await insertSpace();
      await insertMember({ userId, spaceId, role: 'ADMIN', status: 'ACTIVE' });
      await insertMember({
        userId: coAdminUserId,
        spaceId,
        role: 'ADMIN',
        status: 'ACTIVE',
      });

      await usersRepository.delete(authPayloadFor(userId), oidcAuthorization);

      await expect(dbUserRepository.find()).resolves.toEqual([
        expect.objectContaining({ id: coAdminUserId }),
      ]);
      await expect(dbMemberRepository.find()).resolves.toHaveLength(1);
    });

    it('should delete a user whose only admin membership is not active', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbMemberRepository = dataSource.getRepository(Member);
      const userId = await insertUser();
      const spaceId = await insertSpace();
      await insertMember({ userId, spaceId, role: 'ADMIN', status: 'INVITED' });

      await usersRepository.delete(authPayloadFor(userId), oidcAuthorization);

      await expect(dbUserRepository.find()).resolves.toEqual([]);
      await expect(dbMemberRepository.find()).resolves.toEqual([]);
    });

    it('should delete a user who is only a non-admin member of a space', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const userId = await insertUser();
      const adminUserId = await insertUser();
      const spaceId = await insertSpace();
      await insertMember({ userId, spaceId, role: 'MEMBER', status: 'ACTIVE' });
      await insertMember({
        userId: adminUserId,
        spaceId,
        role: 'ADMIN',
        status: 'ACTIVE',
      });

      await usersRepository.delete(authPayloadFor(userId), oidcAuthorization);

      await expect(dbUserRepository.find()).resolves.toEqual([
        expect.objectContaining({ id: adminUserId }),
      ]);
    });

    it('should not delete a user who is the sole active admin of one of several spaces', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbMemberRepository = dataSource.getRepository(Member);
      const userId = await insertUser();
      const coAdminUserId = await insertUser();
      const sharedSpaceId = await insertSpace();
      const soleAdminSpaceId = await insertSpace();
      await insertMember({
        userId,
        spaceId: sharedSpaceId,
        role: 'ADMIN',
        status: 'ACTIVE',
      });
      await insertMember({
        userId: coAdminUserId,
        spaceId: sharedSpaceId,
        role: 'ADMIN',
        status: 'ACTIVE',
      });
      await insertMember({
        userId,
        spaceId: soleAdminSpaceId,
        role: 'ADMIN',
        status: 'ACTIVE',
      });

      await expect(
        usersRepository.delete(authPayloadFor(userId), oidcAuthorization),
      ).rejects.toThrow(
        new ConflictException(
          'Cannot delete account while last admin of a workspace.',
        ),
      );

      await expect(dbUserRepository.find()).resolves.toHaveLength(2);
      await expect(dbMemberRepository.find()).resolves.toHaveLength(3);
      expect(spaceAuditRepository.record).not.toHaveBeenCalled();
    });
  });

  describe('deleteWalletFromUser', () => {
    it('should delete a wallet from a user', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const dbUserRepository = dataSource.getRepository(User);
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({
        status,
      });
      const userId = userInsertResult.identifiers[0].id;
      await dbWalletRepository.insert({
        user: {
          id: userId,
        },
        address: authPayloadDto.signer_address,
      });
      await dbWalletRepository.insert({
        user: {
          id: userId,
        },
        address: walletAddress,
      });
      await expect(dbWalletRepository.find()).resolves.toHaveLength(2);

      const authPayload = new AuthPayload({
        ...authPayloadDto,
        sub: String(userId),
      });
      await usersRepository.deleteWalletFromUser({
        authorization: await approve(),
        walletAddress,
        authPayload,
      });

      const wallets = await dbWalletRepository.find({
        relations: { user: true },
      });
      expect(wallets).toEqual([
        {
          address: authPayload.signer_address,
          addressIndex: null,
          createdAt: expect.any(Date),
          id: wallets[0].id,
          updatedAt: expect.any(Date),
          user: {
            createdAt: expect.any(Date),
            email: null,
            emailIndex: null,
            extUserId: null,
            id: wallets[0].user.id,
            status,
            updatedAt: expect.any(Date),
          },
        },
      ]);
    });

    it('should throw if no wallet is found', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const dbUserRepository = dataSource.getRepository(User);
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({
        status,
      });
      await dbWalletRepository.insert({
        user: {
          id: userInsertResult.identifiers[0].id,
        },
        address: authPayloadDto.signer_address,
      });

      const authPayload = new AuthPayload({
        ...authPayloadDto,
        sub: String(userInsertResult.identifiers[0].id),
      });
      await expect(
        usersRepository.deleteWalletFromUser({
          authorization: await approve(),
          walletAddress,
          authPayload,
        }),
      ).rejects.toThrow('Wallet not found.');
    });
    it('should reject an expired approval that is still stored', async () => {
      const { userId, authPayload, walletRepository } = await insertSiweUser();
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      await walletRepository.insert({
        user: { id: userId },
        address: walletAddress,
      });

      await expect(
        usersRepository.deleteWalletFromUser({
          authorization: await approve(faker.date.recent()),
          authPayload,
          walletAddress,
        }),
      ).rejects.toThrow(AccountAuthorizationRequiredError);

      await expect(walletRepository.find()).resolves.toHaveLength(2);
    });

    it('should reject a replayed approval', async () => {
      const { userId, authPayload, walletRepository } = await insertSiweUser();
      const [first, second] = [
        getAddress(faker.finance.ethereumAddress()),
        getAddress(faker.finance.ethereumAddress()),
      ];
      await walletRepository.insert([
        { user: { id: userId }, address: first },
        { user: { id: userId }, address: second },
      ]);
      const authorization = await approve();
      await usersRepository.deleteWalletFromUser({
        authorization,
        authPayload,
        walletAddress: first,
      });

      await expect(
        usersRepository.deleteWalletFromUser({
          authorization,
          authPayload,
          walletAddress: second,
        }),
      ).rejects.toThrow(AccountAuthorizationRequiredError);

      await expect(walletRepository.find()).resolves.toHaveLength(2);
    });
    it('should not remove a wallet for a signer that is no longer linked', async () => {
      const { userId, walletRepository } = await insertSiweUser();
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      await walletRepository.insert({
        user: { id: userId },
        address: walletAddress,
      });
      const unlinkedSigner = new AuthPayload(
        siweAuthPayloadDtoBuilder().with('sub', String(userId)).build(),
      );

      await expect(
        usersRepository.deleteWalletFromUser({
          authorization: await approve(),
          authPayload: unlinkedSigner,
          walletAddress,
        }),
      ).rejects.toThrow(new NotFoundException('User not found.'));

      await expect(walletRepository.find()).resolves.toHaveLength(2);
    });
  });

  describe('findByWalletAddressOrFail', () => {
    it('should find a user by wallet address', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const address = getAddress(faker.finance.ethereumAddress());
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({
        status,
      });
      await dbWalletRepository.insert({
        user: {
          id: userInsertResult.identifiers[0].id,
        },
        address,
      });

      await expect(
        usersRepository.findByWalletAddressOrFail(address),
      ).resolves.toEqual({
        createdAt: expect.any(Date),
        email: null,
        emailIndex: null,
        extUserId: null,
        id: userInsertResult.identifiers[0].id,
        status,
        updatedAt: expect.any(Date),
      });
    });

    it('should throw if no user is found', async () => {
      const address = getAddress(faker.finance.ethereumAddress());

      await expect(
        usersRepository.findByWalletAddressOrFail(address),
      ).rejects.toThrow('User not found.');
    });
  });

  describe('findByWalletAddress', () => {
    it('should find a user by wallet address', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const address = getAddress(faker.finance.ethereumAddress());
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({
        status,
      });
      await dbWalletRepository.insert({
        user: {
          id: userInsertResult.identifiers[0].id,
        },
        address,
      });

      await expect(
        usersRepository.findByWalletAddress(address),
      ).resolves.toEqual({
        createdAt: expect.any(Date),
        email: null,
        emailIndex: null,
        extUserId: null,
        id: userInsertResult.identifiers[0].id,
        status,
        updatedAt: expect.any(Date),
      });
    });

    it('should return undefined if no user is found', async () => {
      const address = getAddress(faker.finance.ethereumAddress());

      await expect(
        usersRepository.findByWalletAddress(address),
      ).resolves.toBeUndefined();
    });
  });

  describe('findOrCreateByWalletAddress', () => {
    it('should return the existing user id if the wallet already exists', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const address = getAddress(faker.finance.ethereumAddress());
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const userInsertResult = await dbUserRepository.insert({ status });
      const userId = userInsertResult.identifiers[0].id;
      await dbWalletRepository.insert({
        user: { id: userId },
        address,
      });

      const result = await usersRepository.findOrCreateByWalletAddress(address);

      expect(result).toBe(userId);
      // No additional user or wallet should have been created
      await expect(dbUserRepository.find()).resolves.toHaveLength(1);
      await expect(dbWalletRepository.find()).resolves.toHaveLength(1);
    });

    it('should create a new user and wallet if none exists', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const address = getAddress(faker.finance.ethereumAddress());

      const userId = await usersRepository.findOrCreateByWalletAddress(address);

      const user = await dbUserRepository.findOneOrFail({
        where: { id: userId },
      });
      expect(user).toEqual({
        createdAt: expect.any(Date),
        email: null,
        emailIndex: null,
        id: userId,
        status: 'ACTIVE',
        updatedAt: expect.any(Date),
        extUserId: null,
      });

      const wallet = await dbWalletRepository.findOneOrFail({
        where: { address },
        relations: { user: true },
      });
      expect(wallet).toEqual({
        address,
        addressIndex: null,
        createdAt: expect.any(Date),
        id: wallet.id,
        updatedAt: expect.any(Date),
        user: {
          createdAt: expect.any(Date),
          email: null,
          emailIndex: null,
          id: userId,
          status: 'ACTIVE',
          updatedAt: expect.any(Date),
          extUserId: null,
        },
      });
    });

    it('should create a PENDING user when requested', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const address = getAddress(faker.finance.ethereumAddress());

      const userId = await usersRepository.findOrCreateByWalletAddress(
        address,
        'PENDING',
      );

      await expect(
        dbUserRepository.findOneOrFail({ where: { id: userId } }),
      ).resolves.toEqual(expect.objectContaining({ status: 'PENDING' }));
      await expect(
        dbWalletRepository.findOneOrFail({
          where: { address },
          relations: { user: true },
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          user: expect.objectContaining({ id: userId, status: 'PENDING' }),
        }),
      );
    });

    it('should checksum the wallet address when creating', async () => {
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const nonChecksummedAddress = faker.finance
        .ethereumAddress()
        .toLowerCase();

      await usersRepository.findOrCreateByWalletAddress(
        nonChecksummedAddress as Address,
      );

      const wallet = await dbWalletRepository.findOneOrFail({
        where: { address: getAddress(nonChecksummedAddress) },
      });
      expect(wallet).toStrictEqual(
        expect.objectContaining({
          address: getAddress(nonChecksummedAddress),
        }),
      );
    });

    it('should return the existing user id on concurrent duplicate insert', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const dbWalletRepository = dataSource.getRepository(Wallet);
      const address = getAddress(faker.finance.ethereumAddress());

      // Run two calls concurrently — one will win the insert, the other
      // should catch the unique constraint violation and retry the find.
      const [id1, id2] = await Promise.all([
        usersRepository.findOrCreateByWalletAddress(address),
        usersRepository.findOrCreateByWalletAddress(address),
      ]);

      expect(id1).toBe(id2);
      await expect(dbUserRepository.find()).resolves.toHaveLength(1);
      await expect(dbWalletRepository.find()).resolves.toHaveLength(1);
    });
  });

  describe('findOrCreateByExtUserIdAndEmail', () => {
    it('should enforce unique non-null email blind indexes', async () => {
      // Email uniqueness is now enforced by the partial unique index on the
      // blind index column (idx_users_email_index), which replaced idx_users_email
      // once the stored email became non-deterministic ciphertext.
      const dbUserRepository = dataSource.getRepository(User);
      const emailIndex = faker.string.alphanumeric(64);

      await dbUserRepository.insert({ status: 'ACTIVE', emailIndex });

      await expect(
        dbUserRepository.insert({ status: 'ACTIVE', emailIndex }),
      ).rejects.toThrow(/duplicate key|idx_users_email_index/);
    });

    it('should allow multiple users with a null email blind index', async () => {
      // The unique index is partial (WHERE email_index IS NOT NULL), so users
      // without an email — every user while field encryption is disabled — can
      // coexist.
      const dbUserRepository = dataSource.getRepository(User);

      await dbUserRepository.insert({ status: 'ACTIVE', emailIndex: null });
      await dbUserRepository.insert({ status: 'ACTIVE', emailIndex: null });

      await expect(dbUserRepository.count()).resolves.toBe(2);
    });

    it('should store non-lowercase email values verbatim', async () => {
      // The users_email_lowercase_check constraint was dropped so the column can
      // hold ciphertext, which is not lowercase. The lowercase invariant now
      // lives in EmailAddressSchema, applied before values reach the database.
      const dbUserRepository = dataSource.getRepository(User);
      const mixedCaseEmail = faker.internet
        .email()
        .toUpperCase() as EmailAddress;

      const insertResult = await dbUserRepository.insert({
        status: 'ACTIVE',
        email: mixedCaseEmail,
      });

      const stored = await dbUserRepository.findOneOrFail({
        where: { id: insertResult.identifiers[0].id as number },
      });
      expect(stored.email).toBe(mixedCaseEmail);
    });

    it('should persist a normalized email when the user has none yet', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const extUserId = faker.string.uuid();
      const userInsertResult = await dbUserRepository.insert({
        status: 'ACTIVE',
        extUserId,
      });
      const userId = userInsertResult.identifiers[0].id as number;
      const email = fakeEmailAddress();

      await usersRepository.findOrCreateByExtUserIdAndEmail(extUserId, email);

      const user = await dbUserRepository.findOneOrFail({
        where: { id: userId },
      });
      expect(user.email).toBe(email);
    });

    it('should throw when the email belongs to a different user', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const email = fakeEmailAddress();
      const extUserId = faker.string.uuid();

      await dbUserRepository.insert({
        status: 'ACTIVE',
        email,
      });

      await expect(
        usersRepository.findOrCreateByExtUserIdAndEmail(extUserId, email),
      ).rejects.toThrow(UserEmailAlreadyInUseError);
    });

    it('should throw UnauthorizedException when the stored email differs from the OIDC email', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const storedEmail = fakeEmailAddress();
      const extUserId = faker.string.uuid();
      await dbUserRepository.insert({
        status: 'ACTIVE',
        email: storedEmail,
        extUserId,
      });

      await expect(
        usersRepository.findOrCreateByExtUserIdAndEmail(
          extUserId,
          fakeEmailAddress(), // different email
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should claim a PENDING email-invite placeholder and flip it to ACTIVE', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const email = fakeEmailAddress();
      const extUserId = faker.string.uuid();
      const placeholderInsert = await dbUserRepository.insert({
        status: 'PENDING',
        email,
      });
      const placeholderId = placeholderInsert.identifiers[0].id as number;

      const resolvedId = await usersRepository.findOrCreateByExtUserIdAndEmail(
        extUserId,
        email,
      );

      expect(resolvedId).toBe(placeholderId);
      const claimed = await dbUserRepository.findOneOrFail({
        where: { id: placeholderId },
      });
      expect(claimed.status).toBe('ACTIVE');
      expect(claimed.extUserId).toBe(extUserId);
      expect(claimed.email).toBe(email);
    });
  });

  describe('findOrCreateByEmail', () => {
    it('should insert a PENDING user when no row with the email exists', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const email = fakeEmailAddress();

      const userId = await usersRepository.findOrCreateByEmail(email);

      const user = await dbUserRepository.findOneOrFail({
        where: { id: userId },
      });
      expect(user.status).toBe('PENDING');
      expect(user.email).toBe(email);
      expect(user.extUserId).toBeNull();
    });

    it('should be idempotent and return the existing user id on repeated calls', async () => {
      const email = fakeEmailAddress();

      const first = await usersRepository.findOrCreateByEmail(email);
      const second = await usersRepository.findOrCreateByEmail(email);

      expect(first).toBe(second);
    });

    it('should return the existing user id when a user with this email is already ACTIVE', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const email = fakeEmailAddress();
      const insertResult = await dbUserRepository.insert({
        status: 'ACTIVE',
        email,
        extUserId: faker.string.uuid(),
      });
      const existingId = insertResult.identifiers[0].id as number;

      await expect(usersRepository.findOrCreateByEmail(email)).resolves.toBe(
        existingId,
      );
    });
  });

  describe('update', () => {
    it('should update a User', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const userInsertResult = await dbUserRepository.insert({
        status: 'PENDING',
      });
      const userId = userInsertResult.identifiers[0].id;

      await postgresDatabaseService.transaction(async (entityManager) => {
        await usersRepository.update({
          userId,
          user: { id: userId, status: 'ACTIVE' },
          entityManager,
        });
      });

      const user = await dbUserRepository.findOneOrFail({
        where: { id: userId },
      });

      expect(user).toEqual({
        createdAt: expect.any(Date),
        email: null,
        emailIndex: null,
        extUserId: null,
        id: userId,
        status: 'ACTIVE',
        updatedAt: expect.any(Date),
      });
    });
  });

  describe('update status', () => {
    it('should update a User status', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const userInsertResult = await dbUserRepository.insert({
        status: 'PENDING',
      });
      const userId = userInsertResult.identifiers[0].id;
      const status = 'ACTIVE';

      await postgresDatabaseService.transaction(async (entityManager) => {
        await usersRepository.updateStatus({
          userId,
          status,
          entityManager,
        });
      });

      const user = await dbUserRepository.findOneOrFail({
        where: { id: userId },
      });

      expect(user).toEqual({
        createdAt: expect.any(Date),
        email: null,
        emailIndex: null,
        extUserId: null,
        id: userId,
        status,
        updatedAt: expect.any(Date),
      });
    });
  });

  describe('extUserId uniqueness', () => {
    it('should allow multiple users with null extUserId', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const status = faker.helpers.arrayElement(UserStatusKeys);

      await dbUserRepository.insert({ status, extUserId: null });
      await dbUserRepository.insert({ status, extUserId: null });

      const users = await dbUserRepository.find();
      expect(users).toHaveLength(2);
      expect(users[0].extUserId).toBeNull();
      expect(users[1].extUserId).toBeNull();
    });

    it('should allow a user with a unique extUserId', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const extUserId = faker.string.uuid();

      await dbUserRepository.insert({ status, extUserId });

      const user = await dbUserRepository.findOneOrFail({
        where: { extUserId },
      });
      expect(user.extUserId).toBe(extUserId);
    });

    it('should reject duplicate extUserId values', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const extUserId = faker.string.uuid();

      await dbUserRepository.insert({ status, extUserId });

      await expect(
        dbUserRepository.insert({ status, extUserId }),
      ).rejects.toThrow(/duplicate key value violates unique constraint/);
    });

    it('should allow different extUserId values for different users', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const status = faker.helpers.arrayElement(UserStatusKeys);
      const extUserId1 = faker.string.uuid();
      const extUserId2 = faker.string.uuid();

      await dbUserRepository.insert({ status, extUserId: extUserId1 });
      await dbUserRepository.insert({ status, extUserId: extUserId2 });

      const users = await dbUserRepository.find({ order: { id: 'ASC' } });
      expect(users).toHaveLength(2);
      expect(users[0].extUserId).toBe(extUserId1);
      expect(users[1].extUserId).toBe(extUserId2);
    });
  });

  describe('findEmailsByIds', () => {
    it('should return emails for users that have them', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const email1 = faker.internet.email().toLowerCase();
      const email2 = faker.internet.email().toLowerCase();
      const user1 = await dbUserRepository.insert({
        status: 'ACTIVE',
        email: email1,
      });
      const user2 = await dbUserRepository.insert({
        status: 'ACTIVE',
        email: email2,
      });
      const userId1 = user1.identifiers[0].id as number;
      const userId2 = user2.identifiers[0].id as number;

      const result = await usersRepository.findEmailsByIds([userId1, userId2]);

      expect(result).toEqual(
        new Map([
          [userId1, email1],
          [userId2, email2],
        ]),
      );
    });

    it('should skip users with no email', async () => {
      const dbUserRepository = dataSource.getRepository(User);
      const email = faker.internet.email().toLowerCase();
      const userWithEmail = await dbUserRepository.insert({
        status: 'ACTIVE',
        email,
      });
      const userWithoutEmail = await dbUserRepository.insert({
        status: 'ACTIVE',
      });
      const userIdWithEmail = userWithEmail.identifiers[0].id as number;
      const userIdWithoutEmail = userWithoutEmail.identifiers[0].id as number;

      const result = await usersRepository.findEmailsByIds([
        userIdWithEmail,
        userIdWithoutEmail,
      ]);

      expect(result).toEqual(new Map([[userIdWithEmail, email]]));
    });

    it('should return empty map for non-existent user IDs', async () => {
      const result = await usersRepository.findEmailsByIds([999999]);

      expect(result).toEqual(new Map());
    });
  });

  describe('email encryption (real KMS)', () => {
    // Unlike the hand-rolled fake double used elsewhere, this wires the real
    // UserEncryptionService to a real AwsKmsService with only the AWS SDK
    // boundary mocked (same pattern as aws-kms.service.spec.ts). It proves
    // the actual kms:v1:... on-disk contract round-trips through a live
    // repository call, and that a plaintext row read while encryption is
    // enabled is rejected rather than silently passed through.
    const kmsMock = mockClient(KMSClient);
    const keyId = faker.string.uuid();
    const indexKey = Buffer.alloc(INDEX_KEY_LENGTH, 7);

    beforeEach(() => {
      kmsMock.reset();
    });

    // Same mockConfigurationService.getOrThrow/get key-switch idiom used in
    // spaces.repository.integration.spec.ts, rather than a generic path
    // resolver over the whole config tree.
    function buildEncryptingConfigurationService(): MockedObject<IConfigurationService> {
      const wrappedIndexKey = faker.string.alphanumeric(24);
      const accessKeyId = faker.string.alphanumeric(20);
      const secretAccessKey = faker.string.alphanumeric(40);

      const configurationService = vi.mocked({
        get: vi.fn(),
        getOrThrow: vi.fn(),
      } as MockedObject<IConfigurationService>);
      configurationService.get.mockImplementation((key: string) => {
        if (key === 'encryption.indexKey') {
          return wrappedIndexKey;
        }
        if (key === 'encryption.kms.keyId') {
          return keyId;
        }
      });
      configurationService.getOrThrow.mockImplementation((key: string) => {
        if (key === 'encryption.enabled') {
          return true;
        }
        if (key === 'encryption.kms.accessKeyId') {
          return accessKeyId;
        }
        if (key === 'encryption.kms.secretAccessKey') {
          return secretAccessKey;
        }
      });

      return configurationService;
    }

    async function buildEncryptingUsersRepository(): Promise<UsersRepository> {
      const encryptingConfigurationService =
        buildEncryptingConfigurationService();

      // The blind-index key unwrap in onModuleInit is the first Decrypt call.
      kmsMock.on(DecryptCommand).resolvesOnce({ Plaintext: indexKey });

      const fieldCrypto = new KmsEncryptionService(
        encryptingConfigurationService,
        new AwsKmsService(encryptingConfigurationService),
      );
      await fieldCrypto.onModuleInit();
      const userEncryptionService = new UserEncryptionService(fieldCrypto);

      return new UsersRepository(
        postgresDatabaseService,
        new WalletsRepository(
          postgresDatabaseService,
          createMockWalletEncryptionService(),
        ),
        createMockSpaceAuditRepository(),
        userEncryptionService,
        createMockWalletEncryptionService(),
      );
    }

    it('round-trips the real kms:v1: on-disk value through create and decrypt', async () => {
      const encryptingUsersRepository = await buildEncryptingUsersRepository();
      const email = fakeEmailAddress();
      const dataKey = Buffer.alloc(32, 9);
      const wrappedKey = Buffer.from(faker.string.alphanumeric(64));
      kmsMock.on(GenerateDataKeyCommand).resolves({
        Plaintext: new Uint8Array(dataKey),
        CiphertextBlob: new Uint8Array(wrappedKey),
      });
      // Unwrapping the stored data key hands back the same key material; the
      // email itself is then decrypted locally (AES-256-GCM), for real.
      kmsMock
        .on(DecryptCommand)
        .resolves({ Plaintext: new Uint8Array(dataKey) });

      const userId = await encryptingUsersRepository.findOrCreateByEmail(email);

      const dbUserRepository = dataSource.getRepository(User);
      const stored = await dbUserRepository.findOneOrFail({
        where: { id: userId },
      });
      expect(stored.email).toMatch(/^kms:v1:/);
      // The stored envelope embeds the KMS-wrapped data key, not the email.
      const blob = Buffer.from(
        String(stored.email).slice('kms:v1:'.length),
        'base64url',
      );
      expect(blob.subarray(2, 2 + blob.readUInt16BE(0))).toStrictEqual(
        wrappedKey,
      );
      await expect(
        encryptingUsersRepository.findEmailById(userId),
      ).resolves.toBe(email);
    });

    it('rejects a plaintext row read while encryption is enabled', async () => {
      const encryptingUsersRepository = await buildEncryptingUsersRepository();
      const dbUserRepository = dataSource.getRepository(User);
      const email = fakeEmailAddress();
      const insertResult = await dbUserRepository.insert({
        status: 'ACTIVE',
        email,
      });
      const userId = insertResult.identifiers[0].id as number;

      await expect(
        encryptingUsersRepository.findEmailById(userId),
      ).rejects.toThrow('Expected ciphertext but got a plaintext value');
    });
  });
});
