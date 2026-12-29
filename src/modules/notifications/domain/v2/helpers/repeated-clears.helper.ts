// SPDX-License-Identifier: FSL-1.1-MIT
import { setTimeout } from 'node:timers/promises';

type OpenClear = { giveUpTime: number };

/**
 * Clears cache keys, and repeats a clear that fails until it succeeds or the
 * entry has expired. All open keys share one loop, so an outage costs one try at
 * a time.
 */
export class RepeatedClears {
  private readonly openClears = new Map<string, OpenClear>();
  private isRepeating = false;

  constructor(
    private readonly clear: (key: string) => Promise<unknown>,
    private readonly options: {
      retryDelayMilliseconds: number;
      giveUpAfterMilliseconds: number;
      onGiveUp: (key: string) => void;
      onError: (error: unknown) => void;
    },
  ) {}

  get openCount(): number {
    return this.openClears.size;
  }

  /** Tries each key once and leaves what fails to the loop. Never throws. */
  async run(keys: Iterable<string>): Promise<void> {
    const giveUpTime = Date.now() + this.options.giveUpAfterMilliseconds;
    const uniqueKeys = [...new Set(keys)];
    for (const key of uniqueKeys) {
      this.openClears.set(key, { giveUpTime });
    }
    await this.tryAll(uniqueKeys);
    // Not awaited: it lasts until the cache works again
    this.repeat().catch(this.options.onError);
  }

  /** Tries the open keys a last time, for an instance that stops. */
  async finish(): Promise<void> {
    await this.tryAll([...this.openClears.keys()]);
  }

  private async repeat(): Promise<void> {
    if (this.isRepeating) {
      return;
    }
    this.isRepeating = true;
    try {
      while (this.openClears.size > 0) {
        await setTimeout(this.options.retryDelayMilliseconds, undefined, {
          ref: false,
        });
        this.dropExpired();
        const [first, ...others] = this.openClears.keys();
        if (first !== undefined && (await this.tryOne(first))) {
          await this.tryAll(others);
        }
      }
    } finally {
      this.isRepeating = false;
    }
  }

  private async tryAll(keys: ReadonlyArray<string>): Promise<void> {
    await Promise.all(keys.map((key) => this.tryOne(key)));
  }

  private async tryOne(key: string): Promise<boolean> {
    const openClear = this.openClears.get(key);
    try {
      await this.clear(key);
    } catch {
      this.moveToEnd(key);
      return false;
    }
    // Unless a newer change of the same key is still open
    if (this.openClears.get(key) === openClear) {
      this.openClears.delete(key);
    }
    return true;
  }

  /** So that one key that keeps failing does not hold up the others. */
  private moveToEnd(key: string): void {
    const openClear = this.openClears.get(key);
    if (openClear) {
      this.openClears.delete(key);
      this.openClears.set(key, openClear);
    }
  }

  private dropExpired(): void {
    const now = Date.now();
    for (const [key, { giveUpTime }] of this.openClears) {
      if (giveUpTime <= now) {
        this.openClears.delete(key);
        this.options.onGiveUp(key);
      }
    }
  }
}
