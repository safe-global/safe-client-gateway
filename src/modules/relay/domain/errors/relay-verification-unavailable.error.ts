// SPDX-License-Identifier: FSL-1.1-MIT
import { ServiceUnavailableException } from '@nestjs/common';

export class RelayVerificationUnavailableError extends ServiceUnavailableException {
  constructor() {
    super('Relay could not be verified. Please try again later.');
  }
}
