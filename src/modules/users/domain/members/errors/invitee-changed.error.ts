// SPDX-License-Identifier: FSL-1.1-MIT
import { ConflictException } from '@nestjs/common';

/** Not a `UniqueConstraintError`: Workspace setup must retry it, not skip it. */
export class InviteeChangedError extends ConflictException {
  public constructor() {
    super('One of the users changed during the invite. Try again.');
  }
}
