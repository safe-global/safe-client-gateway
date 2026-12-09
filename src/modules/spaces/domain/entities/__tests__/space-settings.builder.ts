// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { IBuilder } from '#/__tests__/builder';
import { Builder } from '#/__tests__/builder';
import {
  DEFAULT_SPACE_CURRENCY,
  type SpaceSettings,
} from '#/modules/spaces/domain/entities/space-settings.entity';

export function spaceSettingsBuilder(): IBuilder<SpaceSettings> {
  // Not the default, so writing the built settings always changes them.
  const currency = faker.helpers.arrayElement(
    faker.definitions.finance.currency
      .map(({ code }) => code)
      .filter((code) => code !== DEFAULT_SPACE_CURRENCY),
  );
  return new Builder<SpaceSettings>().with('currency', currency);
}
