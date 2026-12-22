// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { InviteEmailLimitExceededError } from '#/modules/users/domain/members/errors/invite-email-limit-exceeded.error';

/** Answers invitations over the Workspace invitation email limit with a 429. */
@Catch(InviteEmailLimitExceededError)
export class InviteEmailLimitExceededExceptionFilter
  implements ExceptionFilter
{
  public catch(
    exception: InviteEmailLimitExceededError,
    host: ArgumentsHost,
  ): void {
    const response = host.switchToHttp().getResponse<FastifyReply>();
    const httpException = new HttpExceptionNoLog(
      exception.message,
      HttpStatus.TOO_MANY_REQUESTS,
    );

    response
      .status(httpException.getStatus())
      .send(httpException.getResponse());
  }
}
