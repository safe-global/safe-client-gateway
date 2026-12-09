// SPDX-License-Identifier: FSL-1.1-MIT
import {
  BaseError,
  ContractFunctionExecutionError,
  HttpRequestError,
  LimitExceededRpcError,
  type MulticallResponse,
  ResourceUnavailableRpcError,
  TimeoutError,
} from 'viem';

/** Failures of the RPC itself, as opposed to a call it ran and that failed. */
const INFRASTRUCTURE_ERRORS = [
  HttpRequestError,
  TimeoutError,
  LimitExceededRpcError,
  ResourceUnavailableRpcError,
];

export function isInfrastructureFailure(error: unknown): boolean {
  if (!(error instanceof BaseError)) {
    return true;
  }
  return (
    error.walk((cause) =>
      INFRASTRUCTURE_ERRORS.some((type) => cause instanceof type),
    ) !== null
  );
}

/** Whether an aggregate3 call failed as a whole, rather than the one call inside it. */
export function isBatchFailure(result: MulticallResponse): boolean {
  return (
    result.status === 'failure' &&
    (!(result.error instanceof ContractFunctionExecutionError) ||
      result.error.functionName === 'aggregate3')
  );
}
