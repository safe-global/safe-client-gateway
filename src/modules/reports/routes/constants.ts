// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus } from '@nestjs/common';
import {
  NO_ACTIVE_SUBSCRIPTION_ERROR_CODE,
  NO_ACTIVE_SUBSCRIPTION_MESSAGE,
} from '#/modules/entitlements/domain/errors/no-active-subscription.error';

export const SPACE_ID_PARAM = {
  name: 'spaceId',
  type: 'string',
  description: 'Space UUID',
  example: '123e4567-e89b-12d3-a456-426614174000',
} as const;

export const PERIOD_PARAM = {
  name: 'period',
  type: 'string',
  description: 'A month that ended, as YYYY-MM, or `now` for the live balances',
  example: '2026-11',
} as const;

export const FORBIDDEN = {
  description:
    'User is not a member of this workspace, or the workspace has no ' +
    'active or trialing subscription. Only the latter carries ' +
    `\`code: "${NO_ACTIVE_SUBSCRIPTION_ERROR_CODE}"\`; ` +
    'clients branch on `code`, not on `message`.',
  schema: {
    examples: {
      noActiveSubscription: {
        summary: NO_ACTIVE_SUBSCRIPTION_ERROR_CODE,
        value: {
          code: NO_ACTIVE_SUBSCRIPTION_ERROR_CODE,
          message: NO_ACTIVE_SUBSCRIPTION_MESSAGE,
          statusCode: HttpStatus.FORBIDDEN,
        },
      },
      notMember: {
        summary: 'Not a member (no `code`)',
        value: {
          message: 'User is not a member of this workspace',
          statusCode: HttpStatus.FORBIDDEN,
        },
      },
    },
  },
} as const;

export const TOO_MANY_REQUESTS = {
  description: 'Rate limit reached for this workspace and user',
} as const;
