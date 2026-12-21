// SPDX-License-Identifier: FSL-1.1-MIT
import type { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import type { InviteEmailRecipient } from '#/modules/spaces/domain/entities/invite-email-recipient.entity';

/** A counter that allows at most `max` invitation emails per `ttlSeconds` for each slot. */
export type InviteEmailSendLimit = {
  slot: (recipient: InviteEmailRecipient) => CacheDir;
  ttlSeconds: number;
  max: number;
};
