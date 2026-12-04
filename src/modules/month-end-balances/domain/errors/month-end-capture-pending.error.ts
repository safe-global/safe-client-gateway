// SPDX-License-Identifier: FSL-1.1-MIT

/** Thrown so that the queue retries a run that left Safes to fetch. */
export class MonthEndCapturePendingError extends Error {
  public override readonly name = 'MonthEndCapturePendingError';
}
