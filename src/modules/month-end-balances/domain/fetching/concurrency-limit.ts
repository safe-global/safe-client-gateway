// SPDX-License-Identifier: FSL-1.1-MIT
import type { RequestThrottle } from '#/modules/month-end-balances/domain/fetching/entities/month-end-fetch.entity';

/** Runs at most a fixed number of requests at once; the rest wait in order. */
export class ConcurrencyLimit implements RequestThrottle {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  /** @param maxConcurrent - The most requests in flight; at least 1 */
  constructor(private readonly maxConcurrent: number) {
    if (!(Number.isInteger(maxConcurrent) && maxConcurrent >= 1)) {
      throw new Error(
        `Concurrent requests must be an integer of at least 1, got ${maxConcurrent}.`,
      );
    }
  }

  public async run<T>(request: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await request();
    } finally {
      this.release();
    }
  }

  private async acquire(): Promise<void> {
    if (this.running < this.maxConcurrent) {
      this.running++;
      return;
    }
    // The releasing request hands its slot over, so `running` stays the same.
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) {
      next();
    } else {
      this.running--;
    }
  }
}
