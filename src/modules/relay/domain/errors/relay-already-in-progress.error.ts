// SPDX-License-Identifier: FSL-1.1-MIT
import { ConflictException } from '@nestjs/common';
import type { Address } from 'viem';

export class RelayAlreadyInProgressError extends ConflictException {
  constructor(readonly safe: Address) {
    super(
      `A relay for ${safe} was already submitted. Please try again in a few minutes.`,
    );
  }
}
