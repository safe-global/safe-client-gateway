// SPDX-License-Identifier: FSL-1.1-MIT
import { Injectable, NotFoundException } from '@nestjs/common';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import { notAMemberError } from '#/modules/spaces/domain/space-assert.utils';
import { SpaceIdPipe } from '#/routes/common/pipes/space-id.pipe';

/**
 * {@link SpaceIdPipe} for a route only members may see: an unknown UUID gets
 * the same 403 as a space the caller is not a member of.
 */
@Injectable()
export class MemberSpaceIdPipe extends SpaceIdPipe {
  override async transform(value: string): Promise<Space['id']> {
    try {
      return await super.transform(value);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw notAMemberError();
      }
      throw error;
    }
  }
}
