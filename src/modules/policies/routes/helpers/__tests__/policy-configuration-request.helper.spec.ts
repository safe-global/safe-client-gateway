// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { PolicyConfigurationRequestErrorMessage as ErrorMessage } from '#/modules/policies/routes/entities/policy-configuration-request-error-message.entity';
import { rejectConfigurationRequest } from '#/modules/policies/routes/helpers/policy-configuration-request.helper';

describe('rejectConfigurationRequest', () => {
  it.each([
    [ErrorMessage.UnknownTransaction, 'TRANSACTION_UNKNOWN'],
    [ErrorMessage.Superseded, 'TRANSACTION_SUPERSEDED'],
    [ErrorMessage.HashMismatch, 'SAFE_TX_HASH_MISMATCH'],
    [ErrorMessage.NotRequestConfiguration, 'NOT_REQUEST_CONFIGURATION'],
    [ErrorMessage.NotSafeGuard, 'NOT_SAFE_GUARD'],
    [ErrorMessage.ExecutionFailed, 'TRANSACTION_FAILED'],
    [ErrorMessage.RootNotPending, 'ROOT_NOT_PENDING'],
    [ErrorMessage.NotSigned, 'NOT_SIGNED'],
  ])(
    'should reject "%s" with a 422, unlogged, carrying the code %s',
    (message, code) => {
      const error = rejectConfigurationRequest(message);

      expect(error).toBeInstanceOf(HttpExceptionNoLog);
      expect(error.getStatus()).toBe(422);
      expect(error.getResponse()).toEqual({ statusCode: 422, message, code });
    },
  );
});
