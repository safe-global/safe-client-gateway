// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { UUID_REGEX } from '#/domain/common/constants';

/** The path parameters of a Workspace route. */
export const SpaceParamsSchema = z.object({
  spaceId: z.string().regex(UUID_REGEX),
});
