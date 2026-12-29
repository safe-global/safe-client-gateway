// SPDX-License-Identifier: FSL-1.1-MIT
import { ConflictException, HttpStatus } from '@nestjs/common';
import type { Address } from 'viem';

export const RELAY_ALREADY_IN_PROGRESS_CODE = 'RELAY_ALREADY_IN_PROGRESS';

export class RelayAlreadyInProgressError extends ConflictException {
  constructor(readonly safe: Address) {
    super({
      code: RELAY_ALREADY_IN_PROGRESS_CODE,
      message: `A relay for ${safe} was already submitted. Please try again in a few minutes.`,
      statusCode: HttpStatus.CONFLICT,
    });
  }
}
