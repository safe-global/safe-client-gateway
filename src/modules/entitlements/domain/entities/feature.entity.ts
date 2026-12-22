// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { RowSchema } from '#/datasources/db/v2/entities/row.entity';

/** The stock Safe-seats feature's key, shared by every constant derived from it. */
export const SAFE_SEATS_FEATURE_KEY = 'safe_seats';

/**
 * The catalog keys this API publishes, as an OpenAPI enum. The `features` table
 * is data and its `key` column a plain string, so the response is narrowed to
 * this list and a seeded-but-unpublished key never ships.
 */
export const FEATURE_KEYS = [
  SAFE_SEATS_FEATURE_KEY,
  'copilot_scans',
  'sponsored_transactions',
  'policies',
  'safenet_checks',
  'workspace_notes',
] as const;

export type FeatureKey = (typeof FEATURE_KEYS)[number];

export function isFeatureKey(key: string): key is FeatureKey {
  return (FEATURE_KEYS as ReadonlyArray<string>).includes(key);
}

export const PAID_FEATURES_ON_TRIAL_FEATURE_KEY = 'paid_features_on_trial';

/**
 * Catalog keys that configure a subscription rather than grant a feature. They
 * are read server-side only and never published, so they stay out of
 * {@link FEATURE_KEYS}.
 */
export const INTERNAL_FEATURE_KEYS = [
  PAID_FEATURES_ON_TRIAL_FEATURE_KEY,
] as const;

export function isInternalFeatureKey(key: string): boolean {
  return (INTERNAL_FEATURE_KEYS as ReadonlyArray<string>).includes(key);
}

export enum FeatureType {
  Binary = 'binary',
  Metered = 'metered',
  Value = 'value',
}

export const FeatureTypeSchema = z.enum(FeatureType);

export type Feature = z.infer<typeof FeatureSchema>;

export const FeatureSchema = RowSchema.extend({
  key: z.string(),
  type: FeatureTypeSchema,
  description: z.string(),
  freeEnabled: z.boolean(),
  freeQuota: z.number().int().nullable(),
  freeValue: z.string().nullable(),
  freePeriod: z.number().int().nullable(),
});
