// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { Builder, type IBuilder } from '#/__tests__/builder';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import type { Invitation } from '#/modules/users/domain/entities/invitation.entity';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

export function invitationBuilder(): IBuilder<Invitation> {
  return new Builder<Invitation>()
    .with('userId', faker.number.int({ min: 1 }))
    .with('spaceId', faker.number.int({ min: 1 }))
    .with('spaceUuid', fakeUuid())
    .with('role', faker.helpers.arrayElement(['ADMIN', 'MEMBER'] as const))
    .with('name', nameBuilder())
    .with('status', 'INVITED')
    .with('invitedBy', faker.number.int({ min: 1 }));
}
