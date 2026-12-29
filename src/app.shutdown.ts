// SPDX-License-Identifier: FSL-1.1-MIT
import type { ILoggingService } from '#/logging/logging.interface';

const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/**
 * Ends the process when it takes too long to stop, as a request or job can wait
 * forever for a store that does not answer. Postgres then rolls back what is open.
 */
export function limitShutdownTime(
  loggingService: ILoggingService,
  timeoutMilliseconds: number,
): void {
  for (const signal of SHUTDOWN_SIGNALS) {
    process.once(signal, () => {
      setTimeout(() => {
        loggingService.error(
          `Not stopped after ${timeoutMilliseconds} ms, ending the process`,
        );
        process.exit(1);
      }, timeoutMilliseconds).unref();
    });
  }
}
