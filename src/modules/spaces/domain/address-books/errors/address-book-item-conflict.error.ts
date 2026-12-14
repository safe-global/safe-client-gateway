// SPDX-License-Identifier: FSL-1.1-MIT
import { ConflictException } from '@nestjs/common';

/**
 * A contact for the address was saved after the lookup for existing contacts.
 * Not a `UniqueConstraintError`: callers that skip a duplicate Safe must not skip this.
 */
export class AddressBookItemConflictError extends ConflictException {
  public constructor(
    message = 'A contact with this address already exists in this Workspace.',
  ) {
    super(message);
  }
}
