// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus } from '@nestjs/common';
import { ZodError } from 'zod';
import { LimitReachedError } from '#/datasources/network/entities/errors/limit-reached.error';
import { DataSourceError } from '#/domain/errors/data-source.error';
import { MonthEndFetchError } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';

/** The upstream does not know the requested resource; a retry cannot pass. */
export function isNotFound(error: unknown): boolean {
  return (
    error instanceof DataSourceError && error.code === HttpStatus.NOT_FOUND
  );
}

/** The upstream answered 429; a later retry may pass. */
export function isUpstreamRateLimited(error: unknown): boolean {
  return (
    error instanceof DataSourceError &&
    error.code === HttpStatus.TOO_MANY_REQUESTS
  );
}

/**
 * The upstream or the gateway's own outbound limit refused the request. The
 * gateway's {@link LimitReachedError} refuses a retry at once, so only the
 * upstream case may be retried.
 */
export function isRateLimited(error: unknown): boolean {
  return error instanceof LimitReachedError || isUpstreamRateLimited(error);
}

export function isServerError(error: unknown): boolean {
  return (
    error instanceof DataSourceError &&
    (error.code ?? HttpStatus.SERVICE_UNAVAILABLE) >=
      HttpStatus.INTERNAL_SERVER_ERROR
  );
}

/** A code for the payload; never a message, which can hold an address. */
export function toFetchError(error: unknown): MonthEndFetchError {
  if (isRateLimited(error)) {
    return MonthEndFetchError.RateLimited;
  }
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return MonthEndFetchError.InvalidResponse;
  }
  if (error instanceof DataSourceError) {
    return MonthEndFetchError.UpstreamError;
  }
  return MonthEndFetchError.FetchFailed;
}
