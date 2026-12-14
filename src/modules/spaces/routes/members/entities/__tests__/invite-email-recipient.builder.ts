// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { Builder, type IBuilder } from '#/__tests__/builder';
import type { InviteEmailRecipient } from '#/modules/spaces/routes/members/entities/invite-email-recipient.entity';
import { fakeEmailAddress } from '#/validation/entities/schemas/__tests__/email-address.builder';

export function inviteEmailRecipientBuilder(): IBuilder<InviteEmailRecipient> {
  return new Builder<InviteEmailRecipient>()
    .with('userId', faker.number.int({ min: 1 }))
    .with('email', fakeEmailAddress());
}
