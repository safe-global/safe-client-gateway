// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { IBuilder } from '#/__tests__/builder';
import { Builder } from '#/__tests__/builder';

/**
 * The provision response as safe-auth-service sends it: the user id is the
 * UUID without dashes.
 */
export function provisionedUserResponseBuilder(): IBuilder<{ userId: string }> {
  return new Builder<{ userId: string }>().with(
    'userId',
    faker.string.uuid().replaceAll('-', ''),
  );
}
