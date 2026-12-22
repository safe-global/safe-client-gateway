// SPDX-License-Identifier: FSL-1.1-MIT
import { maxUint256 } from 'viem';
import { z } from 'zod';
import { NonNegativeNumericStringSchema } from '#/validation/entities/schemas/non-negative-numeric-string.schema';

/**
 * Validates a canonical base-10 integer string (see
 * {@link NonNegativeNumericStringSchema}) that fits in a uint256.
 */
export const Uint256StringSchema = NonNegativeNumericStringSchema.max(
  maxUint256.toString().length,
).pipe(
  z.string().refine((value) => BigInt(value) <= maxUint256, {
    error: 'Value exceeds uint256',
  }),
);
