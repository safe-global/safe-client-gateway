// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus } from '@nestjs/common';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';

export class AccountAuthorizationRequiredError extends HttpExceptionNoLog {
  constructor() {
    super('account_authorization_required', HttpStatus.FORBIDDEN);
  }
}
