// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, UnprocessableEntityException } from '@nestjs/common';

export const MAX_GAS_LIMIT_EXCEEDED_CODE = 'MAX_GAS_LIMIT_EXCEEDED';

export class ExceedsMaxGasLimitError extends UnprocessableEntityException {
  readonly code = MAX_GAS_LIMIT_EXCEEDED_CODE;

  constructor(
    readonly current: bigint,
    readonly maxGasLimit: bigint,
  ) {
    super({
      code: MAX_GAS_LIMIT_EXCEEDED_CODE,
      message: `Transaction exceeds maxGasLimit for transaction | current: ${current} | limit: ${maxGasLimit}`,
      statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
    });
  }
}
