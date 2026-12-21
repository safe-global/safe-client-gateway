// SPDX-License-Identifier: FSL-1.1-MIT
import { ConflictException, HttpStatus, Inject } from '@nestjs/common';
import type { Address } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import type { InviteEmailRecipient } from '#/modules/spaces/domain/entities/invite-email-recipient.entity';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import { assertAdmin } from '#/modules/spaces/domain/space-assert.utils';
import type { AcceptInviteDto } from '#/modules/spaces/routes/members/entities/accept-invite.dto.entity';
import type { Invitation } from '#/modules/spaces/routes/members/entities/invitation.entity';
import type { InviteUsersDto } from '#/modules/spaces/routes/members/entities/invite-users.dto.entity';
import type {
  MemberDto,
  MembersDto,
} from '#/modules/spaces/routes/members/entities/members.dto.entity';
import type { UpdateMemberAliasDto } from '#/modules/spaces/routes/members/entities/update-member-name.dto.entity';
import type { UpdateRoleDto } from '#/modules/spaces/routes/members/entities/update-role.dto.entity';
import { SpaceInviteEmailService } from '#/modules/spaces/routes/members/space-invite-email.service';
import type { Invitation as DomainInvitation } from '#/modules/users/domain/entities/invitation.entity';
import {
  InviteType,
  type InviteUserInput,
} from '#/modules/users/domain/entities/invite-user.entity';
import type { User } from '#/modules/users/domain/entities/user.entity';
import {
  assertWithinInviteLimit,
  uniqueInvitees,
} from '#/modules/users/domain/members/invite-limit.rules';
import { MemberEncryptionService } from '#/modules/users/domain/members/member-encryption.service';
import {
  type ExistingInvitePolicy,
  IMembersRepository,
} from '#/modules/users/domain/members/members.repository.interface';

export class MembersService {
  private readonly maxInvites: number;
  private readonly inviteTtlMs: number;
  private readonly inviteCooldownMs: number;

  public constructor(
    @Inject(IMembersRepository)
    private readonly membersRepository: IMembersRepository,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    private readonly spaceInviteEmailService: SpaceInviteEmailService,
    @Inject(MemberEncryptionService)
    private readonly memberEncryptionService: MemberEncryptionService,
  ) {
    this.maxInvites =
      this.configurationService.getOrThrow<number>('spaces.maxInvites');
    this.inviteTtlMs = this.configurationService.getOrThrow<number>(
      'spaces.invite.ttlMs',
    );
    this.inviteCooldownMs =
      this.configurationService.getOrThrow<number>(
        'spaces.invite.emails.cooldownSeconds',
      ) * 1_000;
  }

  /**
   * Invites users and queues invite emails for email invites.
   *
   * @param args.authPayload - Authenticated caller.
   * @param args.spaceId - Target space ID.
   * @param args.inviteUsersDto - Users to invite.
   */
  public async inviteUser(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
    inviteUsersDto: InviteUsersDto;
  }): Promise<Array<Invitation>> {
    const actorUserId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertAdmin(this.membersRepository, args.spaceId, actorUserId);
    const invitations = await this.inviteAs({
      actorUserId,
      spaceId: args.spaceId,
      users: args.inviteUsersDto.users,
    });

    // The domain invitation carries the internal numeric space id for the
    // audit trail; the response contract exposes the UUID only.
    return invitations.map(
      ({ userId, spaceUuid, name, role, status, invitedBy }) => ({
        userId,
        spaceUuid,
        name,
        role,
        status,
        invitedBy,
      }),
    );
  }

  /**
   * Invites users on behalf of `actorUserId`, the recorded inviter, and
   * queues their invite emails. An invitee listed twice is invited once. Once
   * the Workspace reached its invitation email limit, every email invite is
   * refused, a re-invite of a pending invitee included.
   * Authorizes nothing: the caller has, as {@link inviteUser} does for a
   * request, or the Workspace setup does for its creator.
   */
  public async inviteAs(args: {
    actorUserId: User['id'];
    spaceId: Space['id'];
    users: Array<InviteUserInput>;
    onExistingInvite?: ExistingInvitePolicy;
  }): Promise<Array<DomainInvitation>> {
    assertWithinInviteLimit({
      inviteCount: args.users.length,
      maxInvites: this.maxInvites,
    });
    const users = uniqueInvitees(args.users);
    await this.spaceInviteEmailService.assertWithinWorkspaceEmailLimit({
      spaceId: args.spaceId,
      emailCount: users.filter((user) => user.type === InviteType.Email).length,
    });
    const invitations = await this.membersRepository.inviteUsers({
      actorUserId: args.actorUserId,
      spaceId: args.spaceId,
      users,
      inviteExpiresAt: new Date(Date.now() + this.inviteTtlMs),
      onExistingInvite: args.onExistingInvite,
    });

    // Only queue emails after invite creation succeeds.
    await this.spaceInviteEmailService.enqueueInviteEmails({
      recipients: this.toEmailRecipients(users, invitations),
      spaceId: args.spaceId,
    });

    return invitations;
  }

  /** Pairs each email invite with its invitation, which the repository returns in the same order. */
  private toEmailRecipients(
    users: Array<InviteUserInput>,
    invitations: Array<DomainInvitation>,
  ): Array<InviteEmailRecipient> {
    return users.flatMap((user, index) =>
      user.type === InviteType.Email
        ? [{ userId: invitations[index].userId, email: user.email }]
        : [],
    );
  }

  public async renewInvite(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
    userId: User['id'];
  }): Promise<Invitation> {
    const actorUserId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertAdmin(this.membersRepository, args.spaceId, actorUserId);
    const { id, user, name, status, role, invitedBy, space } =
      await this.membersRepository.findOneOrFail(
        {
          user: { id: args.userId },
          space: { id: args.spaceId },
        },
        { user: true, space: true },
      );
    if (status !== 'INVITED') {
      throw new ConflictException('Only a pending invitation can be renewed.');
    }
    await this.spaceInviteEmailService.assertWithinWorkspaceEmailLimit({
      spaceId: args.spaceId,
      emailCount: user.email ? 1 : 0,
    });
    // Egress path: the stored member name may be KMS ciphertext — decrypt
    // before it is returned.
    const decryptedName = await this.memberEncryptionService.decryptName(
      args.spaceId,
      name,
    );
    const renewed = await this.membersRepository.renewInvite({
      memberId: id,
      inviteExpiresAt: new Date(Date.now() + this.inviteTtlMs),
      notRenewedSince: new Date(Date.now() - this.inviteCooldownMs),
      spaceId: args.spaceId,
      spaceUuid: space.uuid,
      targetUserId: args.userId,
      actorUserId,
    });
    if (!renewed) {
      throw new HttpExceptionNoLog(
        'Invitation was renewed recently. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (user.email) {
      await this.spaceInviteEmailService.enqueueInviteEmails({
        recipients: [{ userId: args.userId, email: user.email }],
        spaceId: args.spaceId,
      });
    }

    return {
      userId: args.userId,
      spaceUuid: space.uuid,
      name: decryptedName,
      role,
      status,
      invitedBy,
    };
  }

  public async acceptInvite(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
    acceptInviteDto: AcceptInviteDto;
  }): Promise<void> {
    return await this.membersRepository.acceptInvite({
      authPayload: args.authPayload,
      spaceId: args.spaceId,
      payload: args.acceptInviteDto,
    });
  }

  public async declineInvite(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<void> {
    return await this.membersRepository.declineInvite({
      authPayload: args.authPayload,
      spaceId: args.spaceId,
    });
  }

  public async get(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<MembersDto> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    const members = await this.membersRepository.findAuthorizedMembersOrFail({
      authPayload: args.authPayload,
      spaceId: args.spaceId,
    });
    // The roster includes the caller's own row, so no second query is needed.
    const isActiveAdmin = members.some(
      (member) =>
        member.user.id === userId &&
        member.role === 'ADMIN' &&
        member.status === 'ACTIVE',
    );
    return {
      members: members.map((member) => {
        // Until the member accepts the invite, their identifiers (email,
        // wallet address) are only exposed to active admins.
        const isVisible = member.status === 'ACTIVE' || isActiveAdmin;
        return {
          ...member,
          user: this.toMemberUser(
            member.user,
            isVisible ? member.user.email : null,
            isVisible ? (member.user.address ?? null) : null,
          ),
        };
      }),
    };
  }

  public async getSelfMembership(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<MemberDto> {
    const member = await this.membersRepository.findSelfMembershipOrFail({
      authPayload: args.authPayload,
      spaceId: args.spaceId,
    });
    return {
      ...member,
      user: this.toMemberUser(
        member.user,
        // The caller reads their own row, so identifiers are not gated.
        member.user.email,
        member.user.address ?? null,
      ),
    };
  }

  /**
   * Maps a domain user to the public shape exposed in member responses,
   * explicitly omitting sensitive fields such as `extUserId`.
   */
  private toMemberUser(
    user: User,
    email: User['email'],
    address: Address | null,
  ): MemberDto['user'] {
    return {
      id: user.id,
      status: user.status,
      email,
      address,
    };
  }

  public async updateRole(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
    userId: User['id'];
    updateRoleDto: UpdateRoleDto;
  }): Promise<void> {
    const actorUserId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertAdmin(this.membersRepository, args.spaceId, actorUserId);
    return await this.membersRepository.updateRole({
      actorUserId,
      spaceId: args.spaceId,
      userId: args.userId,
      role: args.updateRoleDto.role,
    });
  }

  public async updateAlias(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
    updateMemberAliasDto: UpdateMemberAliasDto;
  }): Promise<void> {
    await this.membersRepository.updateAlias({
      authPayload: args.authPayload,
      spaceId: args.spaceId,
      alias: args.updateMemberAliasDto.alias,
    });
  }

  public async removeUser(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
    userId: User['id'];
  }): Promise<void> {
    const actorUserId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertAdmin(this.membersRepository, args.spaceId, actorUserId);
    return await this.membersRepository.removeUser({
      actorUserId,
      userId: args.userId,
      spaceId: args.spaceId,
    });
  }

  public async selfRemove(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<void> {
    return await this.membersRepository.removeSelf({
      authPayload: args.authPayload,
      spaceId: args.spaceId,
    });
  }
}
