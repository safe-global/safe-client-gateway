// SPDX-License-Identifier: FSL-1.1-MIT
import type { User } from '#/modules/users/domain/entities/user.entity';
import type { EmailAddress } from '#/validation/entities/schemas/email-address.schema';

export type InviteEmailRecipient = {
  userId: User['id'];
  email: EmailAddress;
};
