// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { NoActiveSubscriptionError } from '#/modules/entitlements/domain/errors/no-active-subscription.error';

/**
 * Registered on subscription-gated routes so the rejection never reaches
 * `GlobalErrorFilter`, which would log a stacktrace for expected steady state.
 */
@Catch(NoActiveSubscriptionError)
export class NoActiveSubscriptionExceptionFilter implements ExceptionFilter {
  public catch(
    exception: NoActiveSubscriptionError,
    host: ArgumentsHost,
  ): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<FastifyReply>();

    response.status(HttpStatus.FORBIDDEN).send(exception.getResponse());
  }
}
