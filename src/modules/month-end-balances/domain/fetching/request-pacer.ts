// SPDX-License-Identifier: FSL-1.1-MIT
import type { RequestThrottle } from '#/modules/month-end-balances/domain/fetching/entities/month-end-fetch.entity';

/** Spaces out the starts of requests to a fixed rate, in this process. */
export class RequestPacer implements RequestThrottle {
  private readonly intervalMs: number;
  private nextStartMs = 0;

  /** @param requestsPerSecond - The highest rate of starts; above 0 */
  constructor(requestsPerSecond: number) {
    if (!(requestsPerSecond > 0)) {
      throw new Error(
        `Requests per second must be above 0, got ${requestsPerSecond}.`,
      );
    }
    this.intervalMs = 1_000 / requestsPerSecond;
  }

  public async run<T>(request: () => Promise<T>): Promise<T> {
    await this.wait();
    return await request();
  }

  /** Resolves when the caller may start its request. */
  public async wait(): Promise<void> {
    const now = Date.now();
    const startMs = Math.max(now, this.nextStartMs);
    this.nextStartMs = startMs + this.intervalMs;
    if (startMs > now) {
      await new Promise((resolve) => setTimeout(resolve, startMs - now));
    }
  }
}
