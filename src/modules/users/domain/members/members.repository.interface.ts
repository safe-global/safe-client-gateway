// SPDX-License-Identifier: FSL-1.1-MIT

import type { UUID } from 'node:crypto';
import type {
  FindManyOptions,
  FindOptionsRelations,
  FindOptionsWhere,
} from 'typeorm';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import type { Member as DbMember } from '#/modules/users/datasources/entities/member.entity.db';
import type { Invitation } from '#/modules/users/domain/entities/invitation.entity';
import type { InviteUserInput } from '#/modules/users/domain/entities/invite-user.entity';
import type { Member } from '#/modules/users/domain/entities/member.entity';
import type { User } from '#/modules/users/domain/entities/user.entity';

export const IMembersRepository = Symbol('IMembersRepository');

export type ExistingInvitePolicy = 'renew' | 'refuse';

export interface IMembersRepository {
  findOneOrFail(
    where: Array<FindOptionsWhere<Member>> | FindOptionsWhere<Member>,
    relations?: FindOptionsRelations<Member>,
  ): Promise<DbMember>;

  findOne(
    where: Array<FindOptionsWhere<Member>> | FindOptionsWhere<Member>,
    relations?: FindOptionsRelations<Member>,
  ): Promise<DbMember | null>;

  findOrFail(
    args?: FindManyOptions<DbMember>,
  ): Promise<[DbMember, ...Array<DbMember>]>;

  find(args?: FindManyOptions<DbMember>): Promise<Array<DbMember>>;

  /**
   * Invites users to a space until the provided expiry date.
   * Existing invited and declined members are re-invited: the stored invite
   * data is overwritten with the new invite, including a refreshed expiry,
   * and the member is pending again. This doubles as resending a (lapsed)
   * invite. Active members cannot be re-invited.
   *
   * Invitees with no user yet are first provisioned in safe-auth-service: when
   * that fails for one of them, no one is invited. The same goes when, in
   * the meantime, the user record of another invitee is deleted or their wallet
   * record belongs to another user.
   */
  inviteUsers(args: {
    /** Recorded as the inviter; authorized by the caller. */
    actorUserId: User['id'];
    spaceId: Space['id'];
    /** One invitation is returned per user, in this order. */
    users: Array<InviteUserInput>;
    inviteExpiresAt: Date;
    /** `refuse` answers a pending or declined invite as a duplicate instead of re-inviting. Default `renew`. */
    onExistingInvite?: ExistingInvitePolicy;
  }): Promise<Array<Invitation>>;

  /**
   * Refreshes the expiry of an existing invite. Callers are responsible for
   * loading the member and enforcing that it is still pending.
   * Returns false, writing nothing, if the member row changed after notRenewedSince.
   */
  renewInvite(args: {
    memberId: Member['id'];
    inviteExpiresAt: Date;
    notRenewedSince: Date;
    spaceId: Space['id'];
    spaceUuid: UUID;
    targetUserId: User['id'];
    actorUserId: User['id'];
  }): Promise<boolean>;

  /**
   * Accepts a pending space invite for the authenticated user.
   * Expired invites cannot be accepted.
   */
  acceptInvite(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
    payload: Pick<Member, 'name'>;
  }): Promise<void>;

  /**
   * Declines a pending space invite for the authenticated user.
   * Expired invites cannot be declined.
   */
  declineInvite(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<void>;

  findAuthorizedMembersOrFail(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<Array<Member>>;

  findSelfMembershipOrFail(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<Member>;

  updateRole(args: {
    actorUserId: User['id'];
    spaceId: Space['id'];
    userId: User['id'];
    role: Member['role'];
  }): Promise<void>;

  updateAlias(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
    alias: Member['alias'];
  }): Promise<void>;

  removeUser(args: {
    actorUserId: User['id'];
    spaceId: Space['id'];
    userId: User['id'];
  }): Promise<void>;

  removeSelf(args: {
    authPayload: AuthPayload;
    spaceId: Space['id'];
  }): Promise<void>;
}
