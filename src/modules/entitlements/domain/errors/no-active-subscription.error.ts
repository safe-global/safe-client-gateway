// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpException, HttpStatus } from '@nestjs/common';

export const NO_ACTIVE_SUBSCRIPTION_ERROR_CODE = 'NO_ACTIVE_SUBSCRIPTION';

export const NO_ACTIVE_SUBSCRIPTION_MESSAGE =
  'Workspace has no active subscription';

/**
 * Thrown for a member of a Workspace without an active or trialing
 * subscription, so a client can show the feature as locked rather than as a
 * missing permission. A 403 with `statusCode`, not a 402 like its siblings,
 * so both 403 bodies of the reports routes have the same shape.
 */
export class NoActiveSubscriptionError extends HttpException {
  public constructor() {
    super(
      {
        code: NO_ACTIVE_SUBSCRIPTION_ERROR_CODE,
        message: NO_ACTIVE_SUBSCRIPTION_MESSAGE,
        statusCode: HttpStatus.FORBIDDEN,
      },
      HttpStatus.FORBIDDEN,
    );
  }
}
