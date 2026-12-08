// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { IBuilder } from '#/__tests__/builder';
import { Builder } from '#/__tests__/builder';
import { DB_MAX_SAFE_INTEGER } from '#/domain/common/constants';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import type { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { spaceSettingsBuilder } from '#/modules/spaces/domain/entities/__tests__/space-settings.builder';
import { ExperimentalFeatures } from '#/modules/spaces/domain/entities/experimental-feature.entity';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

export function spaceBuilder(): IBuilder<Space> {
  return new Builder<Space>()
    .with('id', faker.number.int({ min: 1, max: DB_MAX_SAFE_INTEGER }))
    .with('uuid', fakeUuid())
    .with('name', nameBuilder())
    .with('status', 'ACTIVE')
    .with(
      'experimentalFeatures',
      faker.helpers.arrayElements(ExperimentalFeatures),
    )
    .with('settings', spaceSettingsBuilder().build());
}
