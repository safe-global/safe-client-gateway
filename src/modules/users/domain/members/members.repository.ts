// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  EntityManager,
  FindManyOptions,
  FindOptionsRelations,
  FindOptionsWhere,
  UpdateResult,
} from 'typeorm';
import { Equal, In, IsNull, LessThanOrEqual, Or } from 'typeorm';
import { type Address, getAddress } from 'viem';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { isUniqueConstraintError } from '#/datasources/errors/helpers/is-unique-constraint-error.helper';
import { UniqueConstraintError } from '#/datasources/errors/unique-constraint-error';
import { ILoggingService, LoggingService } from '#/logging/logging.interface';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import { Space as DbSpace } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { SpaceAuditEventType } from '#/modules/spaces/domain/audit/entities/space-audit-event.entity';
import { ISpaceAuditRepository } from '#/modules/spaces/domain/audit/space-audit.repository.interface';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { Member as DbMember } from '#/modules/users/datasources/entities/member.entity.db';
import { User as DbUser } from '#/modules/users/datasources/entities/users.entity.db';
import type { Invitation } from '#/modules/users/domain/entities/invitation.entity';
import {
  InviteType,
  type InviteUserInput,
} from '#/modules/users/domain/entities/invite-user.entity';
import type { Member } from '#/modules/users/domain/entities/member.entity';
import type { User } from '#/modules/users/domain/entities/user.entity';
import { MemberEncryptionService } from '#/modules/users/domain/members/member-encryption.service';
import type {
  ExistingInvitePolicy,
  IMembersRepository,
} from '#/modules/users/domain/members/members.repository.interface';
import {
  activeOrPendingMemberWhere,
  isActiveAdmin,
  isLastActiveAdminOfSpace,
  lockSpaceForAdminChange,
  lockUserForAdminChange,
} from '#/modules/users/domain/members/utils/members.utils';
import { UserEncryptionService } from '#/modules/users/domain/user-encryption.service';
import { IUserProvisioningRepository } from '#/modules/users/domain/user-provisioning.repository.interface';
import { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';
import { WalletEncryptionService } from '#/modules/wallets/domain/wallet-encryption.service';
import { IWalletsRepository } from '#/modules/wallets/domain/wallets.repository.interface';
import type { EmailAddress } from '#/validation/entities/schemas/email-address.schema';

@Injectable()
export class MembersRepository implements IMembersRepository {
  constructor(
    private readonly postgresDatabaseService: PostgresDatabaseService,
    @Inject(IUsersRepository)
    private readonly usersRepository: IUsersRepository,
    @Inject(ISpacesRepository)
    private readonly spacesRepository: ISpacesRepository,
    @Inject(ISpaceAuditRepository)
    private readonly spaceAuditRepository: ISpaceAuditRepository,
    @Inject(IWalletsRepository)
    private readonly walletsRepository: IWalletsRepository,
    private readonly userEncryptionService: UserEncryptionService,
    private readonly walletEncryptionService: WalletEncryptionService,
    private readonly memberEncryptionService: MemberEncryptionService,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
    @Inject(IUserProvisioningRepository)
    private readonly userProvisioningRepository: IUserProvisioningRepository,
  ) {}

  /**
   * Returns copies of loaded members with the `email` of their hydrated
   * users decrypted. Members loaded without the `user` relation are returned
   * as-is.
   */
  private async decryptMemberUserEmails(
    members: Array<DbMember>,
  ): Promise<Array<DbMember>> {
    const decryptedUsers = await this.userEncryptionService.decryptUserEmails(
      members.flatMap((member) => (member.user ? [member.user] : [])),
    );
    const usersById = new Map(decryptedUsers.map((user) => [user.id, user]));
    return members.map((member) =>
      member.user
        ? { ...member, user: usersById.get(member.user.id) ?? member.user }
        : member,
    );
  }

  /**
   * Attaches to each member's user the decrypted address of their lowest-`id`
   * wallet, or `null` without one — fetched via the wallets repository, as
   * the members query does not hydrate `User.wallets`.
   *
   * A failed decryption only nulls that member's address (logged as a
   * warning) — one corrupt wallet row must not fail the whole roster.
   */
  private async attachMemberUserAddresses(
    members: Array<Member>,
  ): Promise<Array<Member>> {
    const userIds = [...new Set(members.map((member) => member.user.id))];
    if (userIds.length === 0) {
      return members;
    }
    const wallets = await this.walletsRepository.find({
      where: { user: { id: In(userIds) } },
      relations: { user: true },
    });
    // Lowest wallet id per user so the address is stable across requests.
    const walletByUserId = new Map<User['id'], Wallet>();
    for (const wallet of [...wallets].sort((a, b) => a.id - b.id)) {
      if (!walletByUserId.has(wallet.user.id)) {
        walletByUserId.set(wallet.user.id, wallet);
      }
    }
    const addressEntries = await Promise.all(
      [...walletByUserId.entries()].map(
        async ([userId, wallet]): Promise<[User['id'], Address] | null> => {
          try {
            return [
              userId,
              getAddress(
                await this.walletEncryptionService.decryptAddress(
                  userId,
                  wallet.address,
                ),
              ),
            ];
          } catch (error) {
            this.loggingService.warn(
              `Failed to decrypt member wallet address; omitting it. userId=${userId}, walletId=${wallet.id}, error=${error}`,
            );
            return null;
          }
        },
      ),
    );
    const addressByUserId = new Map(
      addressEntries.filter((entry) => entry !== null),
    );
    return members.map((member) => ({
      ...member,
      user: {
        ...member.user,
        address: addressByUserId.get(member.user.id) ?? null,
      },
    }));
  }

  private async findSpaceForAuditOrFail(
    entityManager: EntityManager,
    spaceId: Space['id'],
  ): Promise<Pick<DbSpace, 'id' | 'uuid'>> {
    const space = await entityManager.findOne(DbSpace, {
      where: { id: spaceId },
      select: { id: true, uuid: true },
    });
    if (!space) {
      throw new NotFoundException('Workspace not found.');
    }
    return space;
  }

  public async findOneOrFail(
    where: Array<FindOptionsWhere<Member>> | FindOptionsWhere<Member>,
    relations?: FindOptionsRelations<Member>,
  ): Promise<DbMember> {
    const space = await this.findOne(where, relations);

    if (!space) {
      throw new NotFoundException('Member not found.');
    }

    return space;
  }

  public async findOne(
    where: Array<FindOptionsWhere<Member>> | FindOptionsWhere<Member>,
    relations?: FindOptionsRelations<Member>,
  ): Promise<DbMember | null> {
    const membersRepository =
      await this.postgresDatabaseService.getRepository(DbMember);

    const member = await membersRepository.findOne({
      where,
      relations,
    });
    if (!member) {
      return null;
    }
    const [decryptedMember] = await this.decryptMemberUserEmails([member]);
    return decryptedMember;
  }

  public async findOrFail(
    args?: FindManyOptions<DbMember>,
  ): Promise<[DbMember, ...Array<DbMember>]> {
    const members = await this.find(args);

    if (members.length === 0) {
      throw new NotFoundException('No members found.');
    }

    return members as [DbMember, ...Array<DbMember>];
  }

  public async find(
    args?: FindManyOptions<DbMember>,
  ): Promise<Array<DbMember>> {
    const membersRepository =
      await this.postgresDatabaseService.getRepository(DbMember);

    const members = await membersRepository.find(args);
    return await this.decryptMemberUserEmails(members);
  }

  public async inviteUsers(args: {
    actorUserId: User['id'];
    spaceId: Space['id'];
    users: Array<InviteUserInput>;
    inviteExpiresAt: Date;
    onExistingInvite?: ExistingInvitePolicy;
  }): Promise<Array<Invitation>> {
    const userId = args.actorUserId;

    const space = await this.spacesRepository.findOneOrFail({
      where: { id: args.spaceId },
    });

    const invitations: Array<Invitation> = [];
    const walletAddresses = args.users.flatMap((user) =>
      user.type === InviteType.Wallet ? [user.address] : [],
    );
    const walletUserIds =
      await this.findUserIdsByWalletAddress(walletAddresses);
    const emailUserIds = await this.findUserIdsByEmail(
      args.users.flatMap((user) =>
        user.type === InviteType.Email ? [user.email] : [],
      ),
    );
    const findKnownUserId = (user: InviteUserInput): User['id'] | undefined =>
      user.type === InviteType.Wallet
        ? walletUserIds.get(user.address)
        : emailUserIds.get(user.email);
    // Before the transaction, so that no connection is held during the calls
    // and a failed one leaves nothing to undo.
    const authUserIds = await this.provisionInvitees(
      args.users.filter((user) => findKnownUserId(user) === undefined),
    );

    await this.postgresDatabaseService.transaction(async (entityManager) => {
      // Read again, as a wallet record can be deleted during the calls above.
      const currentWalletUserIds = await this.findUserIdsByWalletAddress(
        walletAddresses.filter((address) => walletUserIds.has(address)),
        entityManager,
      );

      for (const userToInvite of args.users) {
        let userIdToInvite: User['id'];
        switch (userToInvite.type) {
          case InviteType.Wallet: {
            userIdToInvite =
              currentWalletUserIds.get(userToInvite.address) ??
              (await this.usersRepository.findOrCreateByWalletAddress(
                userToInvite.address,
                'PENDING',
                entityManager,
              ));
            break;
          }
          case InviteType.Email: {
            userIdToInvite = await this.usersRepository.findOrCreateByEmail(
              userToInvite.email,
              entityManager,
            );
            break;
          }
        }

        // The user record was deleted, or the wallet record belongs to another
        // user, since the calls above. The user found now may have no account.
        const knownUserId = findKnownUserId(userToInvite);
        if (knownUserId !== undefined && knownUserId !== userIdToInvite) {
          throw new UniqueConstraintError(
            'One of the users changed during the invite. Try again.',
          );
        }

        const authUserId = authUserIds.get(userToInvite);
        if (authUserId) {
          await this.linkInvitee({
            entityManager,
            userId: userIdToInvite,
            authUserId,
          });
        }

        const { reinvite } = await this.insertOrUpdateInvite({
          entityManager,
          space,
          userId: userIdToInvite,
          userToInvite,
          invitedBy: userId,
          inviteExpiresAt: args.inviteExpiresAt,
          onExistingInvite: args.onExistingInvite ?? 'renew',
        });

        await this.spaceAuditRepository.record(entityManager, {
          spaceId: space.id,
          spaceUuid: space.uuid,
          eventType: SpaceAuditEventType.MEMBER_INVITED,
          actorUserId: userId,
          payload: {
            targetUserId: userIdToInvite,
            role: userToInvite.role,
            ...(reinvite && { reinvite }),
          },
        });

        invitations.push({
          userId: userIdToInvite,
          spaceId: space.id,
          spaceUuid: space.uuid,
          name: userToInvite.name,
          role: userToInvite.role,
          status: 'INVITED',
          invitedBy: userId,
        });
      }
    });

    return invitations;
  }

  /**
   * Maps each address that belongs to a user to that user's id. Keyed by the
   * raw address string (wallet rows store a plain string); lookups by the
   * caller's `Address` inputs still match by value.
   */
  private async findUserIdsByWalletAddress(
    addresses: Array<Address>,
    entityManager?: EntityManager,
  ): Promise<Map<string, User['id']>> {
    const userIds = new Map<string, User['id']>();
    if (addresses.length === 0) {
      return userIds;
    }
    const indexByAddress = new Map<Address, string | null>(
      addresses.map((address) => [
        address,
        this.walletEncryptionService.addressIndex(address),
      ]),
    );
    const indexes = [...indexByAddress.values()].filter(
      (index): index is string => index !== null,
    );
    const options = {
      where:
        indexes.length > 0
          ? { addressIndex: In(indexes) }
          : { addressIndex: IsNull(), address: In(addresses) },
      relations: { user: true },
    };
    const wallets = entityManager
      ? await entityManager.find(Wallet, options)
      : await this.walletsRepository.find(options);

    const addressByIndex = new Map<string, Address>();
    for (const [address, index] of indexByAddress) {
      if (index !== null) {
        addressByIndex.set(index, address);
      }
    }
    for (const wallet of wallets) {
      const address = wallet.addressIndex
        ? addressByIndex.get(wallet.addressIndex)
        : wallet.address;
      if (address) {
        userIds.set(address, wallet.user.id);
      }
    }
    return userIds;
  }

  /** Maps each email that belongs to a user, a pending one included, to that user's id. */
  private async findUserIdsByEmail(
    emails: Array<EmailAddress>,
  ): Promise<Map<EmailAddress, User['id']>> {
    if (emails.length === 0) {
      return new Map();
    }
    const indexByEmail = new Map(
      emails.map((email) => [
        email,
        this.userEncryptionService.blindIndex(email),
      ]),
    );
    const usersRepository =
      await this.postgresDatabaseService.getRepository(DbUser);
    const users = await usersRepository.find({
      where: [...indexByEmail].map(([email, emailIndex]) =>
        emailIndex ? { emailIndex } : { email },
      ),
      select: { id: true, email: true, emailIndex: true },
    });
    const idByStored = new Map<string | null, User['id']>(
      users.map((user) => [user.emailIndex ?? user.email, user.id]),
    );
    const userIds = new Map<EmailAddress, User['id']>();
    for (const [email, emailIndex] of indexByEmail) {
      const userId = idByStored.get(emailIndex ?? email);
      if (userId !== undefined) {
        userIds.set(email, userId);
      }
    }
    return userIds;
  }

  /**
   * Provisions the given invitees, who have no user yet, in
   * safe-auth-service. The first failure rejects, so that no one in the batch
   * is invited.
   *
   * @returns The safe-auth-service id per invitee, `null` while provisioning is
   * off.
   */
  private async provisionInvitees(
    invitees: Array<InviteUserInput>,
  ): Promise<Map<InviteUserInput, UUID | null>> {
    return new Map(
      await Promise.all(
        invitees.map(
          async (invitee): Promise<[InviteUserInput, UUID | null]> => [
            invitee,
            await this.userProvisioningRepository.provision(
              invitee.type === InviteType.Wallet
                ? { address: invitee.address }
                : { email: invitee.email },
            ),
          ],
        ),
      ),
    );
  }

  private async linkInvitee(args: {
    entityManager: EntityManager;
    userId: User['id'];
    authUserId: UUID;
  }): Promise<void> {
    const { entityManager, userId, authUserId } = args;
    let result: UpdateResult;
    try {
      result = await entityManager.update(
        DbUser,
        // A concurrent invite of the same person stores the same id.
        { id: userId, authUserId: Or(IsNull(), Equal(authUserId)) },
        { authUserId },
      );
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new UniqueConstraintError('One of the users cannot be invited.');
      }
      throw error;
    }
    if (!result.affected) {
      throw new UniqueConstraintError(
        'One of the users changed during the invite. Try again.',
      );
    }
  }

  /** @returns `reinvite: true` when an existing `INVITED` or `DECLINED` member was turned into a fresh invite. */
  private async insertOrUpdateInvite(args: {
    entityManager: EntityManager;
    space: Space;
    userId: User['id'];
    userToInvite: InviteUserInput;
    invitedBy: number | null;
    inviteExpiresAt: Date;
    onExistingInvite: ExistingInvitePolicy;
  }): Promise<{ reinvite: boolean }> {
    const {
      entityManager,
      space,
      userId,
      userToInvite,
      invitedBy,
      inviteExpiresAt,
    } = args;
    const { name, role } = userToInvite;
    const encryptedName = await this.memberEncryptionService.encryptName(
      space.id,
      name,
    );
    const inviteData = {
      name: encryptedName,
      role,
      invitedBy,
      inviteExpiresAt,
    };

    const duplicateInviteError = (): UniqueConstraintError =>
      new UniqueConstraintError(
        userToInvite.type === InviteType.Wallet
          ? `${userToInvite.address} is already in this workspace or has a pending invite.`
          : 'This invitee is already in this workspace or has a pending invite.',
      );

    const existingMember = await entityManager.findOne(DbMember, {
      where: {
        user: { id: userId },
        space: { id: space.id },
      },
    });

    if (!existingMember) {
      try {
        await entityManager.insert(DbMember, {
          user: { id: userId },
          space,
          ...inviteData,
          status: 'INVITED',
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          throw duplicateInviteError();
        }
        throw err;
      }
      return { reinvite: false };
    }

    if (args.onExistingInvite !== 'renew') {
      throw duplicateInviteError();
    }

    if (existingMember.status === 'INVITED') {
      await entityManager.update(DbMember, existingMember.id, inviteData);
      return { reinvite: true };
    }

    if (existingMember.status === 'DECLINED') {
      // Guarded on the status so that only one concurrent re-invite wins the row.
      const { affected } = await entityManager.update(
        DbMember,
        { id: existingMember.id, status: 'DECLINED' },
        { ...inviteData, status: 'INVITED' },
      );
      if (affected) {
        return { reinvite: true };
      }
    }

    throw duplicateInviteError();
  }

  public async renewInvite(args: {
    memberId: Member['id'];
    inviteExpiresAt: Date;
    notRenewedSince: Date;
    spaceId: Space['id'];
    spaceUuid: UUID;
    targetUserId: User['id'];
    actorUserId: User['id'];
  }): Promise<boolean> {
    return await this.postgresDatabaseService.transaction(
      async (entityManager) => {
        const { affected } = await entityManager.update(
          DbMember,
          {
            id: args.memberId,
            updatedAt: LessThanOrEqual(args.notRenewedSince),
          },
          { inviteExpiresAt: args.inviteExpiresAt },
        );
        if (!affected) {
          return false;
        }

        await this.spaceAuditRepository.record(entityManager, {
          spaceId: args.spaceId,
          spaceUuid: args.spaceUuid,
          eventType: SpaceAuditEventType.MEMBER_INVITE_RENEWED,
          actorUserId: args.actorUserId,
          payload: { targetUserId: args.targetUserId },
        });
        return true;
      },
    );
  }

  public async acceptInvite(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
    payload: Pick<Member, 'name'>;
  }): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);

    const space = await this.spacesRepository.findOneOrFail({
      where: {
        id: args.spaceId,
        members: { user: { id: userId }, status: 'INVITED' },
      },
      relations: { members: { user: true } },
    });
    const member = space.members[0];
    this.assertInviteNotExpired(member);

    const encryptedName = await this.memberEncryptionService.encryptName(
      space.id,
      args.payload.name,
    );

    await this.postgresDatabaseService.transaction(async (entityManager) => {
      await entityManager.update(DbMember, member.id, {
        status: 'ACTIVE',
        name: encryptedName,
        inviteExpiresAt: null,
      });

      await this.usersRepository.updateStatus({
        userId,
        status: 'ACTIVE',
        entityManager,
      });

      await this.spaceAuditRepository.record(entityManager, {
        spaceId: space.id,
        spaceUuid: space.uuid,
        eventType: SpaceAuditEventType.MEMBER_INVITE_ACCEPTED,
        actorUserId: userId,
        payload: { targetUserId: userId },
      });
    });
  }

  public async declineInvite(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);

    const space = await this.spacesRepository.findOneOrFail({
      where: {
        id: args.spaceId,
        members: { user: { id: userId }, status: 'INVITED' },
      },
      relations: { members: { user: true } },
    });
    const member = space.members[0];
    this.assertInviteNotExpired(member);

    await this.postgresDatabaseService.transaction(async (entityManager) => {
      await entityManager.update(DbMember, member.id, {
        status: 'DECLINED',
        inviteExpiresAt: null,
      });

      await this.spaceAuditRepository.record(entityManager, {
        spaceId: space.id,
        spaceUuid: space.uuid,
        eventType: SpaceAuditEventType.MEMBER_INVITE_DECLINED,
        actorUserId: userId,
        payload: { targetUserId: userId },
      });
    });
  }

  private assertInviteNotExpired(member: DbMember): void {
    // An `INVITED` member is always expected to carry an expiry;
    // treat a missing one as expired.
    if (
      member.inviteExpiresAt === null ||
      member.inviteExpiresAt.getTime() <= Date.now()
    ) {
      throw new GoneException('Invitation has expired.');
    }
  }

  public async findAuthorizedMembersOrFail(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<Array<Member>> {
    // A pending caller gets only their own invitation row, never the roster
    // (the wallet derives its invite banner from this endpoint).
    const own = await this.findActiveOrInvitedMemberOrFail(args, {
      user: true,
    });
    if (own.status !== 'ACTIVE') {
      return await this.attachMemberUserAddresses([own]);
    }

    const space = await this.spacesRepository.findOneOrFail({
      where: { id: args.spaceId },
      relations: { members: { user: true } },
    });

    const emailDecrypted = await this.decryptMemberUserEmails(space.members);
    const decrypted = await this.memberEncryptionService.decryptMembers(
      args.spaceId,
      emailDecrypted,
    );
    return await this.attachMemberUserAddresses(decrypted);
  }

  public async findSelfMembershipOrFail(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<Member> {
    const member = await this.findActiveOrInvitedMemberOrFail(args, {
      user: true,
    });
    const [memberWithAddress] = await this.attachMemberUserAddresses([member]);
    return memberWithAddress;
  }

  // Skips `findOrFail`'s email decryption to keep KMS calls out of the lock.
  private async findActiveAdminsForUpdateOrFail(
    entityManager: EntityManager,
    spaceId: Space['id'],
  ): Promise<Array<DbMember>> {
    const members = await entityManager.find(DbMember, {
      select: { id: true, role: true, status: true, user: { id: true } },
      where: { space: { id: spaceId }, role: 'ADMIN', status: 'ACTIVE' },
      relations: { user: true },
    });

    if (members.length === 0) {
      throw new NotFoundException('No members found.');
    }

    return members;
  }

  public async updateRole(args: {
    actorUserId: User['id'];
    spaceId: Space['id'];
    userId: User['id'];
    role: Member['role'];
  }): Promise<void> {
    await this.postgresDatabaseService.transaction(async (entityManager) => {
      // Serializes with an in-flight deletion of the target's account.
      await lockUserForAdminChange(entityManager, args.userId);
      await lockSpaceForAdminChange(entityManager, args.spaceId);

      const member = await entityManager.findOne(DbMember, {
        select: { id: true, role: true, status: true },
        where: { user: { id: args.userId }, space: { id: args.spaceId } },
      });
      if (!member) {
        throw new NotFoundException('Member not found.');
      }

      if (args.role !== 'ADMIN') {
        await this.assertTargetIsNotLastAdmin(entityManager, {
          member,
          spaceId: args.spaceId,
          userId: args.userId,
        });
      }

      await entityManager.update(DbMember, member.id, { role: args.role });

      const space = await this.findSpaceForAuditOrFail(
        entityManager,
        args.spaceId,
      );
      await this.spaceAuditRepository.record(entityManager, {
        spaceId: space.id,
        spaceUuid: space.uuid,
        eventType: SpaceAuditEventType.MEMBER_ROLE_UPDATED,
        actorUserId: args.actorUserId,
        payload: {
          targetUserId: args.userId,
          oldRole: member.role,
          newRole: args.role,
        },
      });
    });
  }

  public async updateAlias(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
    alias: Member['alias'];
  }): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);

    await this.postgresDatabaseService.transaction(async (entityManager) => {
      const member = await entityManager.findOne(DbMember, {
        where: { user: { id: userId }, space: { id: args.spaceId } },
      });
      if (!member) {
        throw new NotFoundException('Member not found.');
      }
      if (member.status !== 'ACTIVE') {
        throw new ForbiddenException(
          'The user is not an active member of the workspace.',
        );
      }

      const encryptedAlias =
        args.alias === null
          ? null
          : await this.memberEncryptionService.encryptAlias(
              args.spaceId,
              args.alias,
            );
      await entityManager.update(DbMember, member.id, {
        alias: encryptedAlias,
      });

      const space = await this.findSpaceForAuditOrFail(
        entityManager,
        args.spaceId,
      );
      await this.spaceAuditRepository.record(entityManager, {
        spaceId: space.id,
        spaceUuid: space.uuid,
        eventType: SpaceAuditEventType.MEMBER_ALIAS_UPDATED,
        actorUserId: userId,
        payload: { targetUserId: userId },
      });
    });
  }

  public async removeUser(args: {
    actorUserId: User['id'];
    userId: User['id'];
    spaceId: Space['id'];
  }): Promise<void> {
    await this.postgresDatabaseService.transaction(async (entityManager) => {
      await lockSpaceForAdminChange(entityManager, args.spaceId);

      const member = await entityManager.findOne(DbMember, {
        select: { id: true, role: true, status: true },
        where: { user: { id: args.userId }, space: { id: args.spaceId } },
      });
      if (!member) {
        throw new NotFoundException('Member not found.');
      }

      await this.assertTargetIsNotLastAdmin(entityManager, {
        member,
        spaceId: args.spaceId,
        userId: args.userId,
      });

      await entityManager.delete(DbMember, member.id);

      const space = await this.findSpaceForAuditOrFail(
        entityManager,
        args.spaceId,
      );
      await this.spaceAuditRepository.record(entityManager, {
        spaceId: space.id,
        spaceUuid: space.uuid,
        eventType: SpaceAuditEventType.MEMBER_REMOVED,
        actorUserId: args.actorUserId,
        payload: { targetUserId: args.userId },
      });
    });
  }

  public async removeSelf(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);

    await this.postgresDatabaseService.transaction(async (entityManager) => {
      await lockSpaceForAdminChange(entityManager, args.spaceId);

      const member = await entityManager.findOne(DbMember, {
        where: { user: { id: userId }, space: { id: args.spaceId } },
      });
      if (!member) {
        throw new NotFoundException('Member not found.');
      }

      await this.assertTargetIsNotLastAdmin(entityManager, {
        member,
        spaceId: args.spaceId,
        userId,
      });

      await entityManager.delete(DbMember, member.id);

      const space = await this.findSpaceForAuditOrFail(
        entityManager,
        args.spaceId,
      );
      await this.spaceAuditRepository.record(entityManager, {
        spaceId: space.id,
        spaceUuid: space.uuid,
        eventType: SpaceAuditEventType.MEMBER_LEFT,
        actorUserId: userId,
        payload: { targetUserId: userId },
      });
    });
  }

  // Runs under the space lock, so two concurrent changes cannot both pass.
  private async assertTargetIsNotLastAdmin(
    entityManager: EntityManager,
    args: {
      member: DbMember;
      spaceId: Space['id'];
      userId: User['id'];
    },
  ): Promise<void> {
    if (!isActiveAdmin(args.member)) {
      return;
    }

    const activeAdmins = await this.findActiveAdminsForUpdateOrFail(
      entityManager,
      args.spaceId,
    );
    if (
      isLastActiveAdminOfSpace({ members: activeAdmins, userId: args.userId })
    ) {
      throw new ConflictException('Cannot remove last admin.');
    }
  }

  /**
   * Returns the authenticated user's `ACTIVE` or non-expired `INVITED`
   * membership row for the given space, or throws `ForbiddenException` if none
   * exists.
   */
  private async findActiveOrInvitedMemberOrFail(
    args: {
      authPayload: AuthPayload;
      spaceId: Space['id'];
    },
    relations?: FindOptionsRelations<DbMember>,
  ): Promise<Member> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);

    const membersRepository =
      await this.postgresDatabaseService.getRepository(DbMember);
    const member = await membersRepository.findOne({
      where: activeOrPendingMemberWhere<DbMember>(() => ({
        user: { id: userId },
        space: { id: args.spaceId },
      })),
      relations,
    });
    if (!member) {
      throw new ForbiddenException(
        'The user is not an active member of the workspace.',
      );
    }
    const [emailDecrypted] = await this.decryptMemberUserEmails([member]);
    const [decryptedMember] = await this.memberEncryptionService.decryptMembers(
      args.spaceId,
      [emailDecrypted],
    );
    return decryptedMember;
  }
}
