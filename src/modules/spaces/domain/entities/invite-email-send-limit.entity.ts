// SPDX-License-Identifier: FSL-1.1-MIT
import type { InviteEmailRecipient } from '#/modules/spaces/domain/entities/invite-email-recipient.entity';

/** A counter that allows at most `max` invitation emails per `ttlSeconds` for each key. */
export type InviteEmailSendLimit = {
  key: (recipient: InviteEmailRecipient) => string;
  ttlSeconds: number;
  max: number;
};
