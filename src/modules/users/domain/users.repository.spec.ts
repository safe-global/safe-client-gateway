// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { HttpStatus, UnauthorizedException } from '@nestjs/common';
import { type EntityManager, QueryFailedError } from 'typeorm';
import { getAddress } from 'viem';
import type { Mock, MockedObject } from 'vitest';
import type { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { createMockSpaceAuditRepository } from '#/modules/spaces/domain/audit/__tests__/space-audit.repository.mock';
import { User as DbUser } from '#/modules/users/datasources/entities/users.entity.db';
import { createMockUserProvisioningRepository } from '#/modules/users/domain/__tests__/user-provisioning.repository.mock';
import { UserEmailAlreadyInUseError } from '#/modules/users/domain/errors/user-email-already-in-use.error';
import type { UserEncryptionService } from '#/modules/users/domain/user-encryption.service';
import type { IUserProvisioningRepository } from '#/modules/users/domain/user-provisioning.repository.interface';
import { UsersRepository } from '#/modules/users/domain/users.repository';
import { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';
import { createMockWalletEncryptionService } from '#/modules/wallets/domain/__tests__/wallet-encryption.service.mock';
import type { WalletEncryptionService } from '#/modules/wallets/domain/wallet-encryption.service';
import type { IWalletsRepository } from '#/modules/wallets/domain/wallets.repository.interface';
import { fakeEmailAddress } from '#/validation/entities/schemas/__tests__/email-address.builder';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

function uniqueConstraintError(constraint: string): QueryFailedError {
  const driverError = Object.assign(new Error('duplicate key value'), {
    code: '23505',
    constraint,
  });
  return new QueryFailedError('INSERT', [], driverError as Error);
}

describe('UsersRepository', () => {
  const walletsRepository = {
    create: vi.fn(),
    findOneByAddress: vi.fn(),
    findOneOrFail: vi.fn(),
    deleteByAddress: vi.fn(),
  } as MockedObject<IWalletsRepository>;
  // Passthrough crypto (disabled-like): blind index null, values unchanged, so
  // existing plaintext assertions hold. Encryption + blind-index lookups are
  // covered by integration tests.
  const userEncryptionService = {
    encrypt: vi.fn(),
    decrypt: vi.fn(),
    isEncrypted: vi.fn(),
    blindIndex: vi.fn(),
    decryptUserEmails: vi.fn(),
  } as MockedObject<UserEncryptionService>;

  const loggingService = {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  } as MockedObject<ILoggingService>;

  let postgresDatabaseService: MockedObject<PostgresDatabaseService>;
  let userRepository: {
    find: Mock;
    findOne: Mock;
    findOneOrFail: Mock;
    update: Mock;
    createQueryBuilder: Mock;
  };
  let emailUpdateExecute: Mock;
  let walletEncryptionService: MockedObject<WalletEncryptionService>;
  let userProvisioningRepository: MockedObject<IUserProvisioningRepository>;
  let target: UsersRepository;

  beforeEach(() => {
    vi.resetAllMocks();

    // Chainable stub for persistEmail's UPDATE ... WHERE email IS NULL query.
    emailUpdateExecute = vi.fn().mockResolvedValue({ affected: 1 });
    const queryBuilder = {
      update: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      execute: emailUpdateExecute,
    };

    userRepository = {
      find: vi.fn(),
      findOne: vi.fn(),
      findOneOrFail: vi.fn(),
      update: vi.fn(),
      createQueryBuilder: vi.fn().mockReturnValue(queryBuilder),
    };

    postgresDatabaseService = {
      getRepository: vi.fn().mockResolvedValue(userRepository),
      transaction: vi.fn(),
    } as MockedObject<PostgresDatabaseService>;

    userEncryptionService.encrypt.mockImplementation((_userId, email) =>
      Promise.resolve(email),
    );
    userEncryptionService.decrypt.mockImplementation((_userId, value) =>
      Promise.resolve(value),
    );
    userEncryptionService.isEncrypted.mockReturnValue(false);
    userEncryptionService.blindIndex.mockReturnValue(null);
    // Mirrors the real batch helper, driven by the decrypt mock.
    userEncryptionService.decryptUserEmails.mockImplementation(async (users) =>
      Promise.all(
        users.map(async (user) =>
          user.email
            ? {
                ...user,
                email: await userEncryptionService.decrypt(user.id, user.email),
              }
            : user,
        ),
      ),
    );

    // Created after resetAllMocks so the passthrough implementations survive.
    walletEncryptionService = createMockWalletEncryptionService();

    userProvisioningRepository = createMockUserProvisioningRepository();

    target = new UsersRepository(
      postgresDatabaseService,
      walletsRepository,
      createMockSpaceAuditRepository(),
      userEncryptionService,
      walletEncryptionService,
      userProvisioningRepository,
      loggingService,
    );
  });

  describe('findOrCreateByWalletAddress', () => {
    const mockEntityManager = (args?: {
      walletInsertIdentifiers?: Array<Record<string, unknown>>;
      createdUserId?: number;
      racedUserId?: number;
    }) => {
      const queryBuilder = {
        insert: vi.fn().mockReturnThis(),
        into: vi.fn().mockReturnThis(),
        values: vi.fn().mockReturnThis(),
        orIgnore: vi.fn().mockReturnThis(),
        execute: vi.fn().mockResolvedValue({
          identifiers: args?.walletInsertIdentifiers ?? [
            { id: faker.number.int() },
          ],
        }),
      };

      return {
        findOne: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(
            args?.racedUserId
              ? {
                  user: {
                    id: args.racedUserId,
                  },
                }
              : null,
          ),
        insert: vi.fn().mockResolvedValue({
          identifiers: [
            { id: args?.createdUserId ?? faker.number.int({ min: 1 }) },
          ],
        }),
        createQueryBuilder: vi.fn().mockReturnValue(queryBuilder),
        delete: vi.fn(),
      };
    };

    it('should use the provided entity manager instead of opening a transaction', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const createdUserId = faker.number.int({ min: 1 });
      const entityManager = mockEntityManager({ createdUserId });

      await expect(
        target.findOrCreateByWalletAddress(
          address,
          'PENDING',
          // The test only needs the EntityManager methods used by the helper.
          entityManager as never,
        ),
      ).resolves.toBe(createdUserId);

      expect(postgresDatabaseService.transaction).not.toHaveBeenCalled();
      expect(entityManager.insert).toHaveBeenCalledWith(DbUser, {
        status: 'PENDING',
      });
      expect(entityManager.delete).not.toHaveBeenCalled();
    });

    it('should delete the created user and return the racing wallet user when wallet insert is ignored', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const createdUserId = faker.number.int({ min: 1 });
      const racedUserId = faker.number.int({ min: createdUserId + 1 });
      const entityManager = mockEntityManager({
        createdUserId,
        racedUserId,
        walletInsertIdentifiers: [],
      });

      await expect(
        target.findOrCreateByWalletAddress(
          address,
          'PENDING',
          entityManager as never,
        ),
      ).resolves.toBe(racedUserId);

      expect(entityManager.delete).toHaveBeenCalledWith(DbUser, createdUserId);
    });
    it('should look up by the blind index and insert ciphertext with its blind index when an index key is configured', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const createdUserId = faker.number.int({ min: 1 });
      const addressIndex = faker.string.alphanumeric(24);
      const ciphertext = `kms:v1:${faker.string.alphanumeric(24)}`;
      const entityManager = mockEntityManager({ createdUserId });
      walletEncryptionService.addressIndex.mockReturnValue(addressIndex);
      walletEncryptionService.encryptAddress.mockResolvedValue(ciphertext);

      await expect(
        target.findOrCreateByWalletAddress(
          address,
          'PENDING',
          entityManager as never,
        ),
      ).resolves.toBe(createdUserId);

      expect(entityManager.findOne).toHaveBeenCalledWith(Wallet, {
        where: { addressIndex },
        relations: { user: true },
      });
      expect(walletEncryptionService.encryptAddress).toHaveBeenCalledWith(
        createdUserId,
        address,
      );
      const queryBuilder = entityManager.createQueryBuilder.mock.results[0]
        .value as { values: Mock };
      expect(queryBuilder.values).toHaveBeenCalledWith({
        user: { id: createdUserId },
        address: ciphertext,
        addressIndex,
      });
    });
  });

  describe('deleteWalletFromUser', () => {
    it('should look up ownership by the blind index and delete by the caller plaintext address', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const userId = faker.number.int({ min: 1 });
      const addressIndex = faker.string.alphanumeric(24);
      walletsRepository.findOneByAddress.mockResolvedValue({
        user: { id: userId, email: null },
      } as never);
      walletsRepository.findOneOrFail.mockResolvedValue({
        id: faker.number.int({ min: 1 }),
        address: `kms:v1:${faker.string.alphanumeric(24)}`,
      } as never);
      walletEncryptionService.addressIndex.mockReturnValue(addressIndex);

      await target.deleteWalletFromUser({ walletAddress, authPayload });

      expect(walletsRepository.findOneOrFail).toHaveBeenCalledWith({
        addressIndex,
        user: { id: userId },
      });
      // deleteByAddress resolves the blind index internally from the plaintext;
      // the stored row value (possibly ciphertext) must NOT be passed back in.
      expect(walletsRepository.deleteByAddress).toHaveBeenCalledWith(
        walletAddress,
      );
    });
  });
  describe('findOrCreateByExtUserIdAndEmail', () => {
    it('should return an existing user id without re-persisting when the stored email matches', async () => {
      const userId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      const email = fakeEmailAddress();
      userRepository.findOne.mockResolvedValue({ id: userId, email });

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, email),
      ).resolves.toBe(userId);

      expect(userRepository.findOne).toHaveBeenCalledTimes(1);
      expect(userProvisioningRepository.provision).not.toHaveBeenCalled();
    });

    it('should throw UnauthorizedException when the stored email differs from the OIDC email', async () => {
      const userId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      userRepository.findOne.mockResolvedValue({
        id: userId,
        email: fakeEmailAddress(),
      });

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, fakeEmailAddress()),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should backfill the email when the existing user has none', async () => {
      const userId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      const email = fakeEmailAddress();
      userRepository.findOne.mockResolvedValue({ id: userId, email: null });

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, email),
      ).resolves.toBe(userId);

      expect(emailUpdateExecute).toHaveBeenCalledTimes(1);
    });

    it('should reconcile against the row a concurrent backfill wrote when persistEmail loses the race', async () => {
      const userId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      const email = fakeEmailAddress();
      // Initial read sees no stored email, but another request backfills it
      // first: our UPDATE ... WHERE email IS NULL affects zero rows.
      userRepository.findOne.mockResolvedValue({ id: userId, email: null });
      emailUpdateExecute.mockResolvedValue({ affected: 0 });
      userRepository.findOneOrFail.mockResolvedValue({ id: userId, email });

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, email),
      ).resolves.toBe(userId);

      expect(userRepository.findOneOrFail).toHaveBeenCalledWith({
        where: { id: userId },
        select: { id: true, email: true },
      });
    });

    it('should reject when the row a concurrent backfill wrote has a conflicting email', async () => {
      const userId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      userRepository.findOne.mockResolvedValue({ id: userId, email: null });
      emailUpdateExecute.mockResolvedValue({ affected: 0 });
      userRepository.findOneOrFail.mockResolvedValue({
        id: userId,
        email: fakeEmailAddress(),
      });

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, fakeEmailAddress()),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should create a new user and store the email when none exists', async () => {
      const userId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      const email = fakeEmailAddress();
      userRepository.findOne.mockResolvedValue(null);
      postgresDatabaseService.transaction.mockResolvedValue(userId);

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, email),
      ).resolves.toBe(userId);

      expect(postgresDatabaseService.transaction).toHaveBeenCalledTimes(1);
      expect(emailUpdateExecute).not.toHaveBeenCalled();
    });

    it('should map an email unique-constraint violation on insert to UserEmailAlreadyInUseError', async () => {
      const extUserId = faker.string.uuid();
      userRepository.findOne.mockResolvedValue(null);
      postgresDatabaseService.transaction.mockRejectedValue(
        uniqueConstraintError('idx_users_email_index'),
      );

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, fakeEmailAddress()),
      ).rejects.toThrow(UserEmailAlreadyInUseError);
    });

    it('should reconcile against the racing row when a concurrent insert wins, returning its id on a matching email', async () => {
      const userId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      const email = fakeEmailAddress();
      // Lookups: extUserId → null, email → null (no placeholder to claim),
      // then INSERT loses the race and re-fetch by extUserId finds the row.
      userRepository.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: userId, email });
      postgresDatabaseService.transaction.mockRejectedValue(
        uniqueConstraintError('idx_users_ext_user_id'),
      );

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, email),
      ).resolves.toBe(userId);

      expect(userRepository.findOne).toHaveBeenCalledTimes(3);
      expect(userProvisioningRepository.provision).not.toHaveBeenCalled();
    });

    it('should reject when the racing row has a conflicting email', async () => {
      const userId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      userRepository.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: userId, email: fakeEmailAddress() });
      postgresDatabaseService.transaction.mockRejectedValue(
        uniqueConstraintError('idx_users_ext_user_id'),
      );

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, fakeEmailAddress()),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should claim a PENDING email-invite placeholder and flip it to ACTIVE', async () => {
      const placeholderId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      const email = fakeEmailAddress();
      userRepository.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: placeholderId,
        status: 'PENDING',
        extUserId: null,
      });
      userRepository.update.mockResolvedValue({ affected: 1 });

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, email),
      ).resolves.toBe(placeholderId);

      expect(userRepository.update).toHaveBeenCalledWith(
        expect.objectContaining({
          id: placeholderId,
          status: 'PENDING',
          extUserId: expect.anything(),
        }),
        { extUserId, status: 'ACTIVE' },
      );
      expect(postgresDatabaseService.transaction).not.toHaveBeenCalled();
      expect(userProvisioningRepository.provision).not.toHaveBeenCalled();
    });

    it('should throw when the email belongs to an already-active user', async () => {
      const linkedUserId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      userRepository.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: linkedUserId,
        status: 'ACTIVE',
        extUserId: faker.string.uuid(),
      });

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, fakeEmailAddress()),
      ).rejects.toThrow(UserEmailAlreadyInUseError);
      expect(userRepository.update).not.toHaveBeenCalled();
      expect(postgresDatabaseService.transaction).not.toHaveBeenCalled();
    });

    it('should fall through to INSERT (and surface UserEmailAlreadyInUseError) when the claim UPDATE loses the race', async () => {
      const placeholderId = faker.number.int({ min: 1 });
      const extUserId = faker.string.uuid();
      userRepository.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: placeholderId,
        status: 'PENDING',
        extUserId: null,
      });
      userRepository.update.mockResolvedValue({ affected: 0 });
      postgresDatabaseService.transaction.mockRejectedValue(
        uniqueConstraintError('idx_users_email_index'),
      );

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, fakeEmailAddress()),
      ).rejects.toThrow(UserEmailAlreadyInUseError);
      expect(postgresDatabaseService.transaction).toHaveBeenCalledTimes(1);
    });
  });

  describe('provisioning of new users', () => {
    /** Runs the transaction callback against an entity manager without rows. */
    const mockTransaction = (args: {
      createdUserId: number;
      racedUserId?: number;
    }): void => {
      const queryBuilder = {
        insert: vi.fn().mockReturnThis(),
        into: vi.fn().mockReturnThis(),
        values: vi.fn().mockReturnThis(),
        orIgnore: vi.fn().mockReturnThis(),
        execute: vi.fn().mockResolvedValue({
          identifiers: args.racedUserId
            ? []
            : [{ id: faker.number.int({ min: 1 }) }],
        }),
      };
      const entityManager = {
        findOne: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ user: { id: args.racedUserId } }),
        insert: vi
          .fn()
          .mockResolvedValue({ identifiers: [{ id: args.createdUserId }] }),
        createQueryBuilder: vi.fn().mockReturnValue(queryBuilder),
        delete: vi.fn(),
      };
      postgresDatabaseService.transaction.mockImplementation((callback) =>
        callback(entityManager as unknown as EntityManager),
      );
    };

    const signups = [
      {
        label: 'SIWE login',
        signup: () => {
          const address = getAddress(faker.finance.ethereumAddress());
          return {
            identity: { address },
            run: () => target.findOrCreateByWalletAddress(address),
          };
        },
      },
      {
        label: 'wallet signup',
        signup: () => {
          const authPayload = new AuthPayload(
            siweAuthPayloadDtoBuilder().build(),
          );
          return {
            identity: { address: authPayload.signer_address },
            run: async () =>
              (await target.createWithWallet({ status: 'ACTIVE', authPayload }))
                .id,
          };
        },
      },
      {
        label: 'Auth0 login',
        signup: () => {
          const email = fakeEmailAddress();
          return {
            // Strictly the email: the Auth0 `sub` is never sent.
            identity: { email },
            run: () =>
              target.findOrCreateByExtUserIdAndEmail(
                faker.string.uuid(),
                email,
              ),
          };
        },
      },
    ];

    it.each(signups)(
      'should provision and link the user a $label creates',
      async ({ signup }) => {
        const createdUserId = faker.number.int({ min: 1 });
        const authUserId = fakeUuid();
        mockTransaction({ createdUserId });
        userProvisioningRepository.provision.mockResolvedValue(authUserId);
        const { identity, run } = signup();

        await expect(run()).resolves.toBe(createdUserId);

        expect(
          userProvisioningRepository.provision,
        ).toHaveBeenCalledExactlyOnceWith(identity);
        expect(userRepository.update).toHaveBeenCalledExactlyOnceWith(
          createdUserId,
          { authUserId },
        );
      },
    );

    it.each(signups)(
      'should write nothing for a $label while provisioning is off',
      async ({ signup }) => {
        const createdUserId = faker.number.int({ min: 1 });
        mockTransaction({ createdUserId });

        await expect(signup().run()).resolves.toBe(createdUserId);

        expect(userRepository.update).not.toHaveBeenCalled();
        expect(loggingService.warn).not.toHaveBeenCalled();
      },
    );

    it.each(signups)(
      'should let a $label succeed when provisioning fails',
      async ({ signup }) => {
        const createdUserId = faker.number.int({ min: 1 });
        mockTransaction({ createdUserId });
        userProvisioningRepository.provision.mockRejectedValue(
          new DataSourceError(
            faker.lorem.sentence(),
            HttpStatus.SERVICE_UNAVAILABLE,
          ),
        );

        await expect(signup().run()).resolves.toBe(createdUserId);

        expect(userRepository.update).not.toHaveBeenCalled();
        expect(loggingService.warn).toHaveBeenCalledExactlyOnceWith(
          expect.stringContaining(`userId=${createdUserId}`),
        );
      },
    );

    it('should let the signup succeed when the account belongs to another user, without logging the identity', async () => {
      const createdUserId = faker.number.int({ min: 1 });
      const authUserId = fakeUuid();
      const email = fakeEmailAddress();
      const extUserId = faker.string.uuid();
      mockTransaction({ createdUserId });
      userProvisioningRepository.provision.mockResolvedValue(authUserId);
      const error = uniqueConstraintError('idx_users_auth_user_id');
      error.message = `${email} ${authUserId}`;
      userRepository.update.mockRejectedValue(error);

      await expect(
        target.findOrCreateByExtUserIdAndEmail(extUserId, email),
      ).resolves.toBe(createdUserId);

      expect(loggingService.warn).toHaveBeenCalledExactlyOnceWith(
        `Failed to link a new user to safe-auth-service. userId=${createdUserId}, error=QueryFailedError`,
      );
    });

    it('should not provision the owner of an existing wallet', async () => {
      const userId = faker.number.int({ min: 1 });
      postgresDatabaseService.transaction.mockImplementation((callback) =>
        callback({
          findOne: vi.fn().mockResolvedValue({ user: { id: userId } }),
        } as unknown as EntityManager),
      );

      await expect(
        target.findOrCreateByWalletAddress(
          getAddress(faker.finance.ethereumAddress()),
        ),
      ).resolves.toBe(userId);

      expect(userProvisioningRepository.provision).not.toHaveBeenCalled();
    });

    it('should not provision when a concurrent request created the wallet', async () => {
      const createdUserId = faker.number.int({ min: 1 });
      const racedUserId = createdUserId + 1;
      mockTransaction({ createdUserId, racedUserId });

      await expect(
        target.findOrCreateByWalletAddress(
          getAddress(faker.finance.ethereumAddress()),
        ),
      ).resolves.toBe(racedUserId);

      expect(userProvisioningRepository.provision).not.toHaveBeenCalled();
    });

    it('should leave provisioning to a caller that passes its own transaction', async () => {
      const createdUserId = faker.number.int({ min: 1 });
      mockTransaction({ createdUserId });

      await postgresDatabaseService.transaction((entityManager) =>
        target.findOrCreateByWalletAddress(
          getAddress(faker.finance.ethereumAddress()),
          'PENDING',
          entityManager,
        ),
      );

      expect(userProvisioningRepository.provision).not.toHaveBeenCalled();
    });
  });

  describe('findEmailById', () => {
    it('should return the persisted email', async () => {
      const userId = faker.number.int({ min: 1 });
      const email = fakeEmailAddress();
      userRepository.findOne.mockResolvedValue({ email });

      await expect(target.findEmailById(userId)).resolves.toBe(email);
      expect(userRepository.findOne).toHaveBeenCalledWith({
        where: { id: userId },
        select: { id: true, email: true },
      });
    });

    it('should return undefined when the user has no email', async () => {
      const userId = faker.number.int({ min: 1 });
      userRepository.findOne.mockResolvedValue(null);

      await expect(target.findEmailById(userId)).resolves.toBeUndefined();
    });
  });

  describe('findEmailsByIds', () => {
    it('should return null for empty input without querying', async () => {
      await expect(target.findEmailsByIds([])).resolves.toBeNull();
      expect(userRepository.find).not.toHaveBeenCalled();
    });
  });

  describe('find', () => {
    it('should return users matching the where clause', async () => {
      const userId = faker.number.int({ min: 1 });
      const users = [
        { id: userId, email: fakeEmailAddress() },
        { id: faker.number.int({ min: 1 }), email: fakeEmailAddress() },
      ];
      userRepository.find.mockResolvedValue(users);

      const result = await target.find({ id: userId as never });

      expect(result).toEqual(users);
      expect(userRepository.find).toHaveBeenCalledWith({
        where: { id: userId },
        relations: undefined,
      });
    });

    it('should pass relations to the query', async () => {
      const userId = faker.number.int({ min: 1 });
      userRepository.find.mockResolvedValue([]);

      await target.find({ id: userId as never }, { wallets: true });

      expect(userRepository.find).toHaveBeenCalledWith({
        where: { id: userId },
        relations: { wallets: true },
      });
    });

    it('should return an empty array when no users match', async () => {
      userRepository.find.mockResolvedValue([]);

      const result = await target.find({
        id: faker.number.int({ min: 1 }) as never,
      });

      expect(result).toEqual([]);
    });
  });

  describe('findByWalletAddress', () => {
    it('should decrypt an encrypted email on the wallet owner', async () => {
      const email = fakeEmailAddress();
      const encrypted = `kms:v1:${Buffer.from(email, 'utf8').toString('base64url')}`;
      const user = { id: faker.number.int({ min: 1 }), email: encrypted };
      walletsRepository.findOneByAddress.mockResolvedValue({ user } as never);
      userEncryptionService.decrypt.mockResolvedValue(email);

      const result = await target.findByWalletAddress(
        getAddress(faker.finance.ethereumAddress()),
      );

      expect(result?.email).toBe(email);
    });

    it('should return undefined when no wallet matches', async () => {
      walletsRepository.findOneByAddress.mockResolvedValue(null as never);

      await expect(
        target.findByWalletAddress(getAddress(faker.finance.ethereumAddress())),
      ).resolves.toBeUndefined();
    });
  });
});
