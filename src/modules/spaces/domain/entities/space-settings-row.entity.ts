// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { SpaceSettingsSchema } from '#/modules/spaces/domain/entities/space-settings.entity';

/** The one row an `UPDATE spaces … RETURNING settings` returns. */
export const SpaceSettingsRowSchema = z
  .tuple([z.object({ settings: SpaceSettingsSchema })])
  .transform(([row]) => row);
