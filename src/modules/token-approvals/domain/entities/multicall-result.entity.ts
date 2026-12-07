// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';

export const AllowanceResultSchema = z.object({
  status: z.literal('success'),
  result: z.bigint().nonnegative(),
});

export const DecimalsResultSchema = z.object({
  status: z.literal('success'),
  result: z.number().int().nonnegative(),
});
