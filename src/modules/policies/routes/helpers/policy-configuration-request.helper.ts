// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus } from '@nestjs/common';
import { type Hash, isAddressEqual } from 'viem';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { getSafeTxHash, isQueuedTransaction } from '#/domain/common/utils/safe';
import {
  PolicyConfigurationRequestErrorMessage as ErrorMessage,
  POLICY_CONFIGURATION_REQUEST_ERROR_CODES,
} from '#/modules/policies/routes/entities/policy-configuration-request-error-message.entity';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';

/** The Transaction Service serves any Safe's transaction by hash. */
export function assertQueuedOrExecuted(args: {
  safe: Safe;
  transaction: MultisigTransaction;
}): void {
  if (!isAddressEqual(args.transaction.safe, args.safe.address)) {
    throw rejectConfigurationRequest(ErrorMessage.UnknownTransaction);
  }
  if (!(args.transaction.isExecuted || isQueuedTransaction(args))) {
    throw rejectConfigurationRequest(ErrorMessage.Superseded);
  }
}

/** Recomputed rather than trusting the hash the Transaction Service keys it by. */
export function assertSafeTxHash(args: {
  chainId: string;
  safe: Safe;
  transaction: MultisigTransaction;
}): void {
  let safeTxHash: Hash;
  try {
    safeTxHash = getSafeTxHash(args);
  } catch {
    throw rejectConfigurationRequest(ErrorMessage.HashMismatch);
  }
  if (safeTxHash !== args.transaction.safeTxHash) {
    throw rejectConfigurationRequest(ErrorMessage.HashMismatch);
  }
}

/** A rejected request, unlogged and with a stable `code`: 422 when stored, 409 when discarded. */
export function rejectConfigurationRequest(
  message: ErrorMessage,
  status:
    | HttpStatus.UNPROCESSABLE_ENTITY
    | HttpStatus.CONFLICT = HttpStatus.UNPROCESSABLE_ENTITY,
): HttpExceptionNoLog {
  return new HttpExceptionNoLog(message, status, undefined, {
    code: POLICY_CONFIGURATION_REQUEST_ERROR_CODES[message],
  });
}
