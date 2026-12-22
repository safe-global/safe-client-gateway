// SPDX-License-Identifier: FSL-1.1-MIT
import {
  InviteType,
  type InviteUserInput,
} from '#/modules/users/domain/entities/invite-user.entity';
import { TooManyInvitesError } from '#/modules/users/domain/members/errors/too-many-invites.error';

/** Rejects a batch of invites larger than `maxInvites`. */
export function assertWithinInviteLimit(args: {
  inviteCount: number;
  maxInvites: number;
}): void {
  if (args.inviteCount > args.maxInvites) {
    throw new TooManyInvitesError();
  }
}

/** Each invitee of a batch once: the first entry for an email or a wallet address wins. Inputs are normalised by their schemas. */
export function uniqueInvitees(
  invites: Array<InviteUserInput>,
): Array<InviteUserInput> {
  const byInvitee = new Map<string, InviteUserInput>();
  for (const invite of invites) {
    const invitee =
      invite.type === InviteType.Email ? invite.email : invite.address;
    const key = `${invite.type}:${invitee}`;
    if (!byInvitee.has(key)) {
      byInvitee.set(key, invite);
    }
  }
  return [...byInvitee.values()];
}
