// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import {
  Equal,
  In,
  IsNull,
  LessThanOrEqual,
  Or,
  QueryFailedError,
} from 'typeorm';
import { getAddress } from 'viem';
import type { Mock, MockedObject } from 'vitest';
import type { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { UniqueConstraintError } from '#/datasources/errors/unique-constraint-error';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { createMockSpaceAuditRepository } from '#/modules/spaces/domain/audit/__tests__/space-audit.repository.mock';
import { SpaceAuditEventType } from '#/modules/spaces/domain/audit/entities/space-audit-event.entity';
import type { ISpaceAuditRepository } from '#/modules/spaces/domain/audit/space-audit.repository.interface';
import { spaceBuilder } from '#/modules/spaces/domain/entities/__tests__/space.entity.db.builder';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import {
  emailInviteUserDtoBuilder,
  walletInviteUserDtoBuilder,
} from '#/modules/spaces/routes/members/entities/__tests__/invite-user.dto.builder';
import { memberBuilder } from '#/modules/users/datasources/entities/__tests__/member.entity.db.builder';
import { userBuilder } from '#/modules/users/datasources/entities/__tests__/users.entity.db.builder';
import { Member as DbMember } from '#/modules/users/datasources/entities/member.entity.db';
import { User as DbUser } from '#/modules/users/datasources/entities/users.entity.db';
import { createMockUserEncryptionService } from '#/modules/users/domain/__tests__/user-encryption.service.mock';
import { createMockUserProvisioningRepository } from '#/modules/users/domain/__tests__/user-provisioning.repository.mock';
import {
  InviteType,
  type InviteUserInput,
} from '#/modules/users/domain/entities/invite-user.entity';
import { createMockMemberEncryptionService } from '#/modules/users/domain/members/__tests__/member-encryption.service.mock';
import type { MemberEncryptionService } from '#/modules/users/domain/members/member-encryption.service';
import { MembersRepository } from '#/modules/users/domain/members/members.repository';
import type { UserEncryptionService } from '#/modules/users/domain/user-encryption.service';
import type { IUserProvisioningRepository } from '#/modules/users/domain/user-provisioning.repository.interface';
import type { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import { walletBuilder } from '#/modules/wallets/datasources/entities/__tests__/wallets.entity.db.builder';
import type { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';
import { createMockWalletEncryptionService } from '#/modules/wallets/domain/__tests__/wallet-encryption.service.mock';
import type { WalletEncryptionService } from '#/modules/wallets/domain/wallet-encryption.service';
import type { IWalletsRepository } from '#/modules/wallets/domain/wallets.repository.interface';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

describe('MembersRepository', () => {
  const usersRepository = {
    create: vi.fn(),
    findOrCreateByWalletAddress: vi.fn(),
    findOrCreateByEmail: vi.fn(),
    update: vi.fn(),
    updateStatus: vi.fn(),
  } as MockedObject<IUsersRepository>;
  const spacesRepository = {
    findOneOrFail: vi.fn(),
  } as MockedObject<ISpacesRepository>;
  const walletsRepository = {
    find: vi.fn(),
  } as MockedObject<IWalletsRepository>;
  const loggingService = {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  } as MockedObject<ILoggingService>;

  let entityManager: {
    find: Mock;
    findOne: Mock;
    insert: Mock;
    update: Mock;
  };
  let dbMembersRepository: {
    find: ReturnType<typeof vi.fn>;
    findOne: ReturnType<typeof vi.fn>;
  };
  let postgresDatabaseService: MockedObject<PostgresDatabaseService>;
  let walletEncryptionService: MockedObject<WalletEncryptionService>;
  let userEncryptionService: MockedObject<UserEncryptionService>;
  let spaceAuditRepository: MockedObject<ISpaceAuditRepository>;
  let memberEncryptionService: MockedObject<MemberEncryptionService>;
  let userProvisioningRepository: MockedObject<IUserProvisioningRepository>;
  let target: MembersRepository;

  const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
  const authenticatedUserId = Number(authPayload.sub);
  const space = spaceBuilder().with('members', []).build();
  let inviteExpiresAt: Date;

  beforeEach(() => {
    vi.resetAllMocks();

    inviteExpiresAt = faker.date.future();
    entityManager = {
      find: vi.fn(),
      findOne: vi.fn(),
      insert: vi.fn(),
      update: vi.fn(),
    };
    dbMembersRepository = { find: vi.fn(), findOne: vi.fn() };
    postgresDatabaseService = {
      transaction: vi
        .fn()
        .mockImplementation((callback) => callback(entityManager)),
      getRepository: vi.fn().mockResolvedValue(dbMembersRepository),
    } as MockedObject<PostgresDatabaseService>;
    spacesRepository.findOneOrFail.mockResolvedValue(space);
    // No wallets by default: read paths attach `address: null`.
    walletsRepository.find.mockResolvedValue([]);

    // Created after resetAllMocks so the passthrough implementations survive.
    walletEncryptionService = createMockWalletEncryptionService();
    memberEncryptionService = createMockMemberEncryptionService();
    spaceAuditRepository = createMockSpaceAuditRepository();
    userProvisioningRepository = createMockUserProvisioningRepository();
    userEncryptionService = createMockUserEncryptionService();

    target = new MembersRepository(
      postgresDatabaseService,
      usersRepository,
      spacesRepository,
      spaceAuditRepository,
      walletsRepository,
      userEncryptionService,
      walletEncryptionService,
      memberEncryptionService,
      loggingService,
      userProvisioningRepository,
    );
  });

  /** A wallet with a user, found both before and inside the transaction. */
  function mockExistingWallet(wallet: Wallet): void {
    walletsRepository.find.mockResolvedValue([wallet]);
    entityManager.find.mockResolvedValue([wallet]);
  }

  describe('inviteUsers', () => {
    it('should insert a member invite when the user is not already in the space', async () => {
      const wallet = walletBuilder().build();
      const userToInvite = {
        type: InviteType.Wallet,
        address: getAddress(wallet.address),
        role: 'MEMBER' as const,
        name: nameBuilder(),
      };
      mockExistingWallet(wallet);
      entityManager.findOne.mockResolvedValue(null);

      await expect(
        target.inviteUsers({
          actorUserId: Number(authPayload.sub),
          spaceId: space.id,
          users: [userToInvite],
          inviteExpiresAt,
        }),
      ).resolves.toEqual([
        {
          userId: wallet.user.id,
          spaceId: space.id,
          spaceUuid: space.uuid,
          name: userToInvite.name,
          role: userToInvite.role,
          status: 'INVITED',
          invitedBy: authenticatedUserId,
        },
      ]);

      expect(entityManager.insert).toHaveBeenCalledWith(DbMember, {
        user: { id: wallet.user.id },
        space,
        name: userToInvite.name,
        role: userToInvite.role,
        status: 'INVITED',
        invitedBy: authenticatedUserId,
        inviteExpiresAt,
      });
    });

    it('should overwrite the stale invite metadata of an existing invited member', async () => {
      const staleInvitedBy = authenticatedUserId + 1;
      const staleInviteExpiresAt = faker.date.past();
      const existingMember = memberBuilder()
        .with('space', space)
        .with('status', 'INVITED')
        .with('role', 'MEMBER')
        .with('invitedBy', staleInvitedBy)
        .with('inviteExpiresAt', staleInviteExpiresAt)
        .build();
      const wallet = walletBuilder().with('user', existingMember.user).build();
      const userToInvite = {
        type: InviteType.Wallet,
        address: getAddress(wallet.address),
        role: 'ADMIN' as const,
        name: nameBuilder(),
      };
      mockExistingWallet(wallet);
      entityManager.findOne.mockResolvedValue(existingMember);

      await target.inviteUsers({
        actorUserId: Number(authPayload.sub),
        spaceId: space.id,
        users: [userToInvite],
        inviteExpiresAt,
      });

      // The re-invite refreshes name, role and the invite metadata
      // (invitedBy + inviteExpiresAt) rather than preserving the stale values.
      expect(entityManager.update).toHaveBeenCalledWith(
        DbMember,
        existingMember.id,
        {
          name: userToInvite.name,
          role: userToInvite.role,
          invitedBy: authenticatedUserId,
          inviteExpiresAt,
        },
      );
      expect(entityManager.update).not.toHaveBeenCalledWith(
        DbMember,
        existingMember.id,
        expect.objectContaining({ role: existingMember.role }),
      );
      expect(entityManager.update).not.toHaveBeenCalledWith(
        DbMember,
        existingMember.id,
        expect.objectContaining({ invitedBy: staleInvitedBy }),
      );
      expect(entityManager.update).not.toHaveBeenCalledWith(
        DbMember,
        existingMember.id,
        expect.objectContaining({ inviteExpiresAt: staleInviteExpiresAt }),
      );
      expect(entityManager.insert).not.toHaveBeenCalled();
    });

    it('should throw without attempting an insert when the existing member is active', async () => {
      const existingMember = memberBuilder()
        .with('space', space)
        .with('status', 'ACTIVE')
        .build();
      const wallet = walletBuilder().with('user', existingMember.user).build();
      const userToInvite = {
        type: InviteType.Wallet,
        address: getAddress(wallet.address),
        role: 'ADMIN' as const,
        name: nameBuilder(),
      };
      mockExistingWallet(wallet);
      entityManager.findOne.mockResolvedValue(existingMember);

      await expect(
        target.inviteUsers({
          actorUserId: Number(authPayload.sub),
          spaceId: space.id,
          users: [userToInvite],
          inviteExpiresAt,
        }),
      ).rejects.toThrow(
        new UniqueConstraintError(
          `${wallet.address} is already in this workspace or has a pending invite.`,
        ),
      );
      expect(entityManager.insert).not.toHaveBeenCalled();
      expect(entityManager.update).not.toHaveBeenCalled();
    });

    it('should turn a declined member back into a fresh invite', async () => {
      const existingMember = memberBuilder()
        .with('space', space)
        .with('status', 'DECLINED')
        .with('role', 'MEMBER')
        .with('invitedBy', authenticatedUserId + 1)
        .with('inviteExpiresAt', null)
        .build();
      const wallet = walletBuilder().with('user', existingMember.user).build();
      const userToInvite = {
        type: InviteType.Wallet,
        address: getAddress(wallet.address),
        role: 'ADMIN' as const,
        name: nameBuilder(),
      };
      mockExistingWallet(wallet);
      entityManager.findOne.mockResolvedValue(existingMember);
      entityManager.update.mockResolvedValue({ affected: 1 });

      await expect(
        target.inviteUsers({
          actorUserId: Number(authPayload.sub),
          spaceId: space.id,
          users: [userToInvite],
          inviteExpiresAt,
        }),
      ).resolves.toEqual([
        {
          userId: existingMember.user.id,
          spaceId: space.id,
          spaceUuid: space.uuid,
          name: userToInvite.name,
          role: userToInvite.role,
          status: 'INVITED',
          invitedBy: authenticatedUserId,
        },
      ]);

      expect(entityManager.update).toHaveBeenCalledExactlyOnceWith(
        DbMember,
        { id: existingMember.id, status: 'DECLINED' },
        {
          name: userToInvite.name,
          role: userToInvite.role,
          status: 'INVITED',
          invitedBy: authenticatedUserId,
          inviteExpiresAt,
        },
      );
      expect(entityManager.insert).not.toHaveBeenCalled();
      expect(spaceAuditRepository.record).toHaveBeenCalledExactlyOnceWith(
        entityManager,
        expect.objectContaining({
          eventType: SpaceAuditEventType.MEMBER_INVITED,
          actorUserId: authenticatedUserId,
          payload: {
            targetUserId: existingMember.user.id,
            role: userToInvite.role,
            reinvite: true,
          },
        }),
      );
    });

    it.each(['INVITED', 'DECLINED'] as const)(
      'should throw without writing when told not to re-invite the %s row',
      async (status) => {
        const existingMember = memberBuilder()
          .with('space', space)
          .with('status', status)
          .build();
        const wallet = walletBuilder()
          .with('user', existingMember.user)
          .build();
        mockExistingWallet(wallet);
        entityManager.findOne.mockResolvedValue(existingMember);

        await expect(
          target.inviteUsers({
            actorUserId: Number(authPayload.sub),
            spaceId: space.id,
            users: [
              {
                type: InviteType.Wallet,
                address: getAddress(wallet.address),
                role: 'MEMBER',
                name: nameBuilder(),
              },
            ],
            inviteExpiresAt,
            onExistingInvite: 'refuse',
          }),
        ).rejects.toThrow(
          new UniqueConstraintError(
            `${wallet.address} is already in this workspace or has a pending invite.`,
          ),
        );
        expect(entityManager.insert).not.toHaveBeenCalled();
        expect(entityManager.update).not.toHaveBeenCalled();
        expect(spaceAuditRepository.record).not.toHaveBeenCalled();
      },
    );

    it('should throw and record nothing when the declined row changed before the re-invite was written', async () => {
      const existingMember = memberBuilder()
        .with('space', space)
        .with('status', 'DECLINED')
        .build();
      const wallet = walletBuilder().with('user', existingMember.user).build();
      mockExistingWallet(wallet);
      entityManager.findOne.mockResolvedValue(existingMember);
      entityManager.update.mockResolvedValue({ affected: 0 });

      await expect(
        target.inviteUsers({
          actorUserId: Number(authPayload.sub),
          spaceId: space.id,
          users: [
            {
              type: InviteType.Wallet,
              address: getAddress(wallet.address),
              role: 'MEMBER',
              name: nameBuilder(),
            },
          ],
          inviteExpiresAt,
        }),
      ).rejects.toThrow(
        new UniqueConstraintError(
          `${wallet.address} is already in this workspace or has a pending invite.`,
        ),
      );
      expect(entityManager.update).toHaveBeenCalledExactlyOnceWith(
        DbMember,
        { id: existingMember.id, status: 'DECLINED' },
        expect.objectContaining({ status: 'INVITED' }),
      );
      expect(spaceAuditRepository.record).not.toHaveBeenCalled();
    });

    it('should translate insert unique constraint races to a domain error', async () => {
      const wallet = walletBuilder().build();
      const userToInvite = {
        type: InviteType.Wallet,
        address: getAddress(wallet.address),
        role: 'MEMBER' as const,
        name: nameBuilder(),
      };
      mockExistingWallet(wallet);
      entityManager.findOne.mockResolvedValue(null);
      entityManager.insert.mockRejectedValue(
        new QueryFailedError(
          '',
          [],
          Object.assign(new Error(), { code: '23505' }),
        ),
      );

      await expect(
        target.inviteUsers({
          actorUserId: Number(authPayload.sub),
          spaceId: space.id,
          users: [userToInvite],
          inviteExpiresAt,
        }),
      ).rejects.toThrow(
        new UniqueConstraintError(
          `${wallet.address} is already in this workspace or has a pending invite.`,
        ),
      );
      expect(entityManager.insert).toHaveBeenCalled();
    });
    it('should resolve wallets found via the blind index back to the invited plaintext address', async () => {
      const wallet = walletBuilder().build();
      const encryptedRow = {
        ...wallet,
        address: 'kms:v1:ciphertext',
        addressIndex: 'address-token',
      } as Wallet;
      const userToInvite = {
        type: InviteType.Wallet,
        address: getAddress(wallet.address),
        role: 'MEMBER' as const,
        name: nameBuilder(),
      };
      walletEncryptionService.addressIndex.mockReturnValue('address-token');
      mockExistingWallet(encryptedRow);
      entityManager.findOne.mockResolvedValue(null);

      await target.inviteUsers({
        actorUserId: Number(authPayload.sub),
        spaceId: space.id,
        users: [userToInvite],
        inviteExpiresAt,
      });

      expect(walletsRepository.find).toHaveBeenCalledWith({
        where: { addressIndex: In(['address-token']) },
        relations: { user: true },
      });
      // The encrypted row resolved to the existing user: no new user/wallet.
      expect(userProvisioningRepository.provision).not.toHaveBeenCalled();
      expect(
        usersRepository.findOrCreateByWalletAddress,
      ).not.toHaveBeenCalled();
      expect(entityManager.insert).toHaveBeenCalledWith(
        DbMember,
        expect.objectContaining({ user: { id: wallet.user.id } }),
      );
    });

    it('should encrypt the member name before inserting an invite', async () => {
      const wallet = walletBuilder().build();
      const userToInvite = {
        type: InviteType.Wallet,
        address: getAddress(wallet.address),
        role: 'MEMBER' as const,
        name: nameBuilder(),
      };
      const ciphertext = `kms:v1:${faker.string.hexadecimal()}`;
      memberEncryptionService.encryptName.mockResolvedValue(ciphertext);
      mockExistingWallet(wallet);
      entityManager.findOne.mockResolvedValue(null);

      await target.inviteUsers({
        actorUserId: Number(authPayload.sub),
        spaceId: space.id,
        users: [userToInvite],
        inviteExpiresAt,
      });

      expect(memberEncryptionService.encryptName).toHaveBeenCalledWith(
        space.id,
        userToInvite.name,
      );
      expect(entityManager.insert).toHaveBeenCalledWith(
        DbMember,
        expect.objectContaining({ name: ciphertext }),
      );
    });

    it.each(['INVITED', 'DECLINED'] as const)(
      'should encrypt the member name when re-inviting a %s member',
      async (status) => {
        const existingMember = memberBuilder()
          .with('space', space)
          .with('status', status)
          .build();
        const wallet = walletBuilder()
          .with('user', existingMember.user)
          .build();
        const userToInvite = {
          type: InviteType.Wallet,
          address: getAddress(wallet.address),
          role: 'ADMIN' as const,
          name: nameBuilder(),
        };
        const ciphertext = `kms:v1:${faker.string.hexadecimal()}`;
        memberEncryptionService.encryptName.mockResolvedValue(ciphertext);
        mockExistingWallet(wallet);
        entityManager.findOne.mockResolvedValue(existingMember);
        entityManager.update.mockResolvedValue({ affected: 1 });

        await target.inviteUsers({
          actorUserId: Number(authPayload.sub),
          spaceId: space.id,
          users: [userToInvite],
          inviteExpiresAt,
        });

        expect(memberEncryptionService.encryptName).toHaveBeenCalledWith(
          space.id,
          userToInvite.name,
        );
        expect(entityManager.update).toHaveBeenCalledExactlyOnceWith(
          DbMember,
          expect.anything(),
          expect.objectContaining({ name: ciphertext }),
        );
      },
    );
  });

  describe('inviteUsers provisioning', () => {
    const newUserId = faker.number.int({ min: 1 });

    beforeEach(() => {
      dbMembersRepository.find.mockResolvedValue([]);
      entityManager.findOne.mockResolvedValue(null);
      entityManager.update.mockResolvedValue({ affected: 1 });
      usersRepository.findOrCreateByWalletAddress.mockResolvedValue(newUserId);
      usersRepository.findOrCreateByEmail.mockResolvedValue(newUserId);
    });

    const invite = (users: Array<InviteUserInput>): Promise<unknown> =>
      target.inviteUsers({
        actorUserId: authenticatedUserId,
        spaceId: space.id,
        users,
        inviteExpiresAt,
      });

    it.each([
      {
        label: 'wallet',
        create: () => {
          const user = walletInviteUserDtoBuilder().build();
          return { user, identity: { address: user.address } };
        },
      },
      {
        label: 'email',
        create: () => {
          const user = emailInviteUserDtoBuilder().build();
          return { user, identity: { email: user.email } };
        },
      },
    ])('should provision and link a new $label invitee', async ({ create }) => {
      const { user, identity } = create();
      const authUserId = fakeUuid();
      userProvisioningRepository.provision.mockResolvedValue(authUserId);

      await invite([user]);

      expect(
        userProvisioningRepository.provision,
      ).toHaveBeenCalledExactlyOnceWith(identity);
      expect(entityManager.update).toHaveBeenCalledExactlyOnceWith(
        DbUser,
        { id: newUserId, authUserId: Or(IsNull(), Equal(authUserId)) },
        { authUserId },
      );
    });

    it('should refuse when the user found after provisioning has another account', async () => {
      userProvisioningRepository.provision.mockResolvedValue(fakeUuid());
      entityManager.update.mockResolvedValue({ affected: 0 });

      await expect(
        invite([walletInviteUserDtoBuilder().build()]),
      ).rejects.toThrow(
        new UniqueConstraintError(
          'One of the users changed during the invite. Try again.',
        ),
      );

      expect(entityManager.insert).not.toHaveBeenCalled();
      expect(spaceAuditRepository.record).not.toHaveBeenCalled();
    });

    it('should invite no one when provisioning fails for one of them', async () => {
      const failure = new DataSourceError(
        faker.lorem.sentence(),
        HttpStatus.SERVICE_UNAVAILABLE,
      );
      userProvisioningRepository.provision
        .mockResolvedValueOnce(fakeUuid())
        .mockRejectedValueOnce(failure);

      await expect(
        invite([
          walletInviteUserDtoBuilder().build(),
          emailInviteUserDtoBuilder().build(),
        ]),
      ).rejects.toBe(failure);

      expect(postgresDatabaseService.transaction).not.toHaveBeenCalled();
    });

    it('should not provision invitees who already have a user', async () => {
      const wallet = walletBuilder().build();
      const walletInvite = walletInviteUserDtoBuilder()
        .with('address', getAddress(wallet.address))
        .build();
      const emailInvite = emailInviteUserDtoBuilder().build();
      mockExistingWallet(wallet);
      const emailUser = userBuilder().with('email', emailInvite.email).build();
      dbMembersRepository.find.mockResolvedValue([emailUser]);
      usersRepository.findOrCreateByEmail.mockResolvedValue(emailUser.id);

      await invite([walletInvite, emailInvite]);

      expect(userProvisioningRepository.provision).not.toHaveBeenCalled();
      expect(entityManager.update).not.toHaveBeenCalled();
    });

    it('should recognise an existing user by the blind index of the email', async () => {
      const known = emailInviteUserDtoBuilder().build();
      const unknown = emailInviteUserDtoBuilder().build();
      userEncryptionService.blindIndex.mockImplementation(
        (email) => `index:${email}`,
      );
      const knownUser = userBuilder().build();
      usersRepository.findOrCreateByEmail.mockResolvedValueOnce(knownUser.id);
      dbMembersRepository.find.mockResolvedValue([
        {
          ...knownUser,
          email: `kms:v1:${faker.string.alphanumeric(24)}`,
          emailIndex: `index:${known.email}`,
        },
      ]);

      await invite([known, unknown]);

      expect(dbMembersRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: [
            { emailIndex: `index:${known.email}` },
            { emailIndex: `index:${unknown.email}` },
          ],
        }),
      );
      expect(
        userProvisioningRepository.provision,
      ).toHaveBeenCalledExactlyOnceWith({ email: unknown.email });
    });

    it.each([
      {
        label: 'wallet',
        create: (): InviteUserInput => {
          const wallet = walletBuilder().build();
          walletsRepository.find.mockResolvedValue([wallet]);
          entityManager.find.mockResolvedValue([
            { ...wallet, user: { ...wallet.user, id: wallet.user.id + 1 } },
          ]);
          return walletInviteUserDtoBuilder()
            .with('address', getAddress(wallet.address))
            .build();
        },
      },
      {
        label: 'email',
        create: (): InviteUserInput => {
          const invitee = emailInviteUserDtoBuilder().build();
          const user = userBuilder().with('email', invitee.email).build();
          dbMembersRepository.find.mockResolvedValue([user]);
          usersRepository.findOrCreateByEmail.mockResolvedValue(user.id + 1);
          return invitee;
        },
      },
    ])(
      'should refuse when the $label belongs to another user than before provisioning',
      async ({ create }) => {
        await expect(invite([create()])).rejects.toThrow(
          new UniqueConstraintError(
            'One of the users changed during the invite. Try again.',
          ),
        );

        expect(entityManager.insert).not.toHaveBeenCalled();
        expect(spaceAuditRepository.record).not.toHaveBeenCalled();
      },
    );

    it('should invite without linking while provisioning is off', async () => {
      await expect(
        invite([emailInviteUserDtoBuilder().build()]),
      ).resolves.toHaveLength(1);

      expect(entityManager.update).not.toHaveBeenCalled();
    });

    it('should refuse with a neutral conflict when the account belongs to another user', async () => {
      userProvisioningRepository.provision.mockResolvedValue(fakeUuid());
      entityManager.update.mockRejectedValue(
        new QueryFailedError(
          '',
          [],
          Object.assign(new Error(), { code: '23505' }),
        ),
      );

      await expect(
        invite([emailInviteUserDtoBuilder().build()]),
      ).rejects.toThrow(
        new UniqueConstraintError('One of the users cannot be invited.'),
      );
      expect(entityManager.insert).not.toHaveBeenCalled();
    });
  });

  describe('acceptInvite', () => {
    it('should encrypt the accepted name before storing it', async () => {
      const member = memberBuilder()
        .with('status', 'INVITED')
        .with('inviteExpiresAt', faker.date.future())
        .build();
      member.user.id = authenticatedUserId;
      const acceptingSpace = spaceBuilder().with('members', [member]).build();
      spacesRepository.findOneOrFail.mockResolvedValue(acceptingSpace);
      const name = nameBuilder();
      const ciphertext = `kms:v1:${faker.string.hexadecimal()}`;
      memberEncryptionService.encryptName.mockResolvedValue(ciphertext);

      await target.acceptInvite({
        authPayload,
        spaceId: acceptingSpace.id,
        payload: { name },
      });

      expect(memberEncryptionService.encryptName).toHaveBeenCalledWith(
        acceptingSpace.id,
        name,
      );
      expect(entityManager.update).toHaveBeenCalledWith(
        DbMember,
        member.id,
        expect.objectContaining({ name: ciphertext }),
      );
    });
  });

  describe('updateAlias', () => {
    it('should encrypt the alias before storing it', async () => {
      const member = memberBuilder().with('status', 'ACTIVE').build();
      member.user.id = authenticatedUserId;
      entityManager.findOne.mockResolvedValue(member);
      const alias = nameBuilder();
      const ciphertext = `kms:v1:${faker.string.hexadecimal()}`;
      memberEncryptionService.encryptAlias.mockResolvedValue(ciphertext);

      await target.updateAlias({
        authPayload,
        spaceId: space.id,
        alias,
      });

      expect(memberEncryptionService.encryptAlias).toHaveBeenCalledWith(
        space.id,
        alias,
      );
      expect(entityManager.update).toHaveBeenCalledWith(
        DbMember,
        member.id,
        expect.objectContaining({ alias: ciphertext }),
      );
    });

    it('should store a null alias without invoking encryption', async () => {
      const member = memberBuilder().with('status', 'ACTIVE').build();
      member.user.id = authenticatedUserId;
      entityManager.findOne.mockResolvedValue(member);

      await target.updateAlias({
        authPayload,
        spaceId: space.id,
        alias: null,
      });

      expect(memberEncryptionService.encryptAlias).not.toHaveBeenCalled();
      expect(entityManager.update).toHaveBeenCalledWith(
        DbMember,
        member.id,
        expect.objectContaining({ alias: null }),
      );
    });
  });

  describe('findSelfMembershipOrFail', () => {
    it('should decrypt the member name and alias for the returned membership', async () => {
      const member = memberBuilder().with('status', 'ACTIVE').build();
      member.user.id = authenticatedUserId;
      dbMembersRepository.findOne.mockResolvedValue(member);
      memberEncryptionService.decryptMembers.mockImplementation(
        (_spaceId, members) =>
          Promise.resolve(
            members.map((m) => ({
              ...m,
              name: 'plain-name',
              alias: 'plain-alias',
            })),
          ),
      );

      const result = await target.findSelfMembershipOrFail({
        authPayload,
        spaceId: space.id,
      });

      expect(memberEncryptionService.decryptMembers).toHaveBeenCalledWith(
        space.id,
        expect.arrayContaining([expect.objectContaining({ id: member.id })]),
      );
      expect(result).toMatchObject({
        name: 'plain-name',
        alias: 'plain-alias',
      });
    });

    it('should attach the decrypted wallet address to the returned membership', async () => {
      const member = memberBuilder().with('status', 'ACTIVE').build();
      member.user.id = authenticatedUserId;
      dbMembersRepository.findOne.mockResolvedValue(member);
      const wallet = walletBuilder().with('user', member.user).build();
      walletsRepository.find.mockResolvedValue([wallet]);

      const result = await target.findSelfMembershipOrFail({
        authPayload,
        spaceId: space.id,
      });

      expect(walletsRepository.find).toHaveBeenCalledWith({
        where: { user: { id: In([member.user.id]) } },
        relations: { user: true },
      });
      expect(result.user.address).toBe(wallet.address);
    });

    it('should attach a null address when the user has no wallets', async () => {
      const member = memberBuilder().with('status', 'ACTIVE').build();
      member.user.id = authenticatedUserId;
      dbMembersRepository.findOne.mockResolvedValue(member);

      const result = await target.findSelfMembershipOrFail({
        authPayload,
        spaceId: space.id,
      });

      expect(result.user.address).toBeNull();
    });
  });

  describe('findAuthorizedMembersOrFail', () => {
    it('should decrypt the name and alias of every roster member', async () => {
      const self = memberBuilder().with('status', 'ACTIVE').build();
      self.user.id = authenticatedUserId;
      const other = memberBuilder().with('status', 'ACTIVE').build();
      dbMembersRepository.findOne.mockResolvedValue(self);
      const rosterSpace = spaceBuilder().with('members', [self, other]).build();
      spacesRepository.findOneOrFail.mockResolvedValue(rosterSpace);
      memberEncryptionService.decryptMembers.mockImplementation(
        (_spaceId, members) =>
          Promise.resolve(
            members.map((m) => ({ ...m, name: 'plain', alias: 'plain' })),
          ),
      );

      const result = await target.findAuthorizedMembersOrFail({
        authPayload,
        spaceId: rosterSpace.id,
      });

      expect(memberEncryptionService.decryptMembers).toHaveBeenCalledWith(
        rosterSpace.id,
        expect.arrayContaining([
          expect.objectContaining({ id: self.id }),
          expect.objectContaining({ id: other.id }),
        ]),
      );
      expect(result).toHaveLength(2);
      expect(
        result.every((m) => m.name === 'plain' && m.alias === 'plain'),
      ).toBe(true);
    });

    it('should attach the decrypted lowest-id wallet address of each roster member', async () => {
      const self = memberBuilder().with('status', 'ACTIVE').build();
      self.user.id = authenticatedUserId;
      const other = memberBuilder().with('status', 'ACTIVE').build();
      dbMembersRepository.findOne.mockResolvedValue(self);
      const rosterSpace = spaceBuilder().with('members', [self, other]).build();
      spacesRepository.findOneOrFail.mockResolvedValue(rosterSpace);
      const lowWallet = walletBuilder()
        .with('id', 1)
        .with('user', other.user)
        .build();
      const highWallet = walletBuilder()
        .with('id', 2)
        .with('user', other.user)
        .build();
      // Returned in the "wrong" order to prove the lowest-id sort, not a
      // query-side ORDER BY (the query has none).
      walletsRepository.find.mockResolvedValue([highWallet, lowWallet]);

      const result = await target.findAuthorizedMembersOrFail({
        authPayload,
        spaceId: rosterSpace.id,
      });

      expect(walletsRepository.find).toHaveBeenLastCalledWith({
        where: { user: { id: In([self.user.id, other.user.id]) } },
        relations: { user: true },
      });
      // One KMS decryption per user, for the chosen wallet only.
      expect(walletEncryptionService.decryptAddress).toHaveBeenCalledTimes(1);
      expect(walletEncryptionService.decryptAddress).toHaveBeenCalledWith(
        other.user.id,
        lowWallet.address,
      );
      expect(result[0].user.address).toBeNull();
      expect(result[1].user.address).toBe(lowWallet.address);
    });

    it('should null the address of a member whose decryption fails without failing the roster', async () => {
      const self = memberBuilder().with('status', 'ACTIVE').build();
      self.user.id = authenticatedUserId;
      const other = memberBuilder().with('status', 'ACTIVE').build();
      dbMembersRepository.findOne.mockResolvedValue(self);
      const rosterSpace = spaceBuilder().with('members', [self, other]).build();
      spacesRepository.findOneOrFail.mockResolvedValue(rosterSpace);
      const selfWallet = walletBuilder().with('user', self.user).build();
      const otherWallet = walletBuilder().with('user', other.user).build();
      walletsRepository.find.mockResolvedValue([selfWallet, otherWallet]);
      walletEncryptionService.decryptAddress.mockImplementation(
        (userId, value) =>
          userId === other.user.id
            ? Promise.reject(new Error('KMS decryption failed'))
            : Promise.resolve(value),
      );

      const result = await target.findAuthorizedMembersOrFail({
        authPayload,
        spaceId: rosterSpace.id,
      });

      expect(result[0].user.address).toBe(selfWallet.address);
      expect(result[1].user.address).toBeNull();
      expect(loggingService.warn).toHaveBeenCalledTimes(1);
    });
  });

  describe('renewInvite', () => {
    it("should update the member's inviteExpiresAt and record the renewal", async () => {
      const memberId = faker.number.int();
      const targetUserId = faker.number.int();
      const notRenewedSince = faker.date.past();
      entityManager.update.mockResolvedValue({ affected: 1 });

      await expect(
        target.renewInvite({
          memberId,
          inviteExpiresAt,
          notRenewedSince,
          spaceId: space.id,
          spaceUuid: space.uuid,
          targetUserId,
          actorUserId: authenticatedUserId,
        }),
      ).resolves.toBe(true);

      expect(entityManager.update).toHaveBeenCalledWith(
        DbMember,
        { id: memberId, updatedAt: LessThanOrEqual(notRenewedSince) },
        { inviteExpiresAt },
      );
      expect(spaceAuditRepository.record).toHaveBeenCalledWith(
        entityManager,
        expect.objectContaining({
          eventType: SpaceAuditEventType.MEMBER_INVITE_RENEWED,
        }),
      );
    });

    it('should return false and record nothing when the member changed after notRenewedSince', async () => {
      entityManager.update.mockResolvedValue({ affected: 0 });

      await expect(
        target.renewInvite({
          memberId: faker.number.int(),
          inviteExpiresAt,
          notRenewedSince: faker.date.past(),
          spaceId: space.id,
          spaceUuid: space.uuid,
          targetUserId: faker.number.int(),
          actorUserId: authenticatedUserId,
        }),
      ).resolves.toBe(false);

      expect(spaceAuditRepository.record).not.toHaveBeenCalled();
    });
  });
});
