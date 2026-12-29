// SPDX-License-Identifier: FSL-1.1-MIT

/**
 * Rejects if {@link promise} does not settle within {@link timeoutMs}. The work
 * behind the promise goes on, and its late result is ignored.
 */
export async function promiseWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const { promise: timeout, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => reject(new Error(`Timed out after ${timeoutMs} ms`)),
    timeoutMs,
  );
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
