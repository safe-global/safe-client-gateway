// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus } from '@nestjs/common';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';

/** Invitations whose emails would take the Workspace over its invitation email limit. */
export class InviteEmailLimitExceededError extends HttpExceptionNoLog {
  public constructor() {
    super(
      'This workspace has reached its limit of invitation emails. Try again later.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
