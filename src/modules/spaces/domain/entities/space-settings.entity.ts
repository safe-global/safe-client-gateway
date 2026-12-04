// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { FiatCodeSchema } from '#/validation/entities/schemas/fiat-code.schema';

export const DEFAULT_SPACE_CURRENCY = 'USD';

export type SpaceSettings = z.infer<typeof SpaceSettingsSchema>;

/** The stored settings with the defaults of missing keys applied. */
export const SpaceSettingsSchema = z.object({
  currency: FiatCodeSchema.default(DEFAULT_SPACE_CURRENCY),
});

export type SpaceSettingsUpdate = z.infer<typeof SpaceSettingsUpdateSchema>;

/** The keys a write merges into the stored settings; absent keys stay as they are. */
export const SpaceSettingsUpdateSchema = z.object({
  currency: FiatCodeSchema.optional(),
});
