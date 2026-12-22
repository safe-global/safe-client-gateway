// SPDX-License-Identifier: FSL-1.1-MIT
import { ConflictException } from '@nestjs/common';

/**
 * A new contact hit the address unique index: another transaction saved it after
 * the lookup for existing contacts, or the input repeats the address.
 * Not a `UniqueConstraintError`: callers that skip a duplicate Safe must not skip this.
 */
export class AddressBookItemConflictError extends ConflictException {
  public constructor(
    message = 'A contact with this address was saved by another request, or the address appears more than once in this request.',
  ) {
    super(message);
  }

  /** The approval's transaction rolled back, so its request is still pending. */
  public static duringApproval(): AddressBookItemConflictError {
    return new AddressBookItemConflictError(
      'A contact with this address was added while this request was being approved. The request is still pending: review it again.',
    );
  }
}
