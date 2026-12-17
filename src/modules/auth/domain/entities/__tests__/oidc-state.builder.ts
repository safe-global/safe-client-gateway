// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { IBuilder } from '#/__tests__/builder';
import { Builder } from '#/__tests__/builder';
import type { OidcState } from '#/modules/auth/domain/entities/oidc-state.entity';

export function oidcStateBuilder(): IBuilder<OidcState> {
  return new Builder<OidcState>().with(
    'csrf',
    faker.string.hexadecimal({ length: 64, casing: 'lower', prefix: '' }),
  );
}
