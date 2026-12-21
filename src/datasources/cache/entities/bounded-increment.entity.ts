// SPDX-License-Identifier: FSL-1.1-MIT

/** Outcome of incrementing a counter that must not pass a limit. */
export type BoundedIncrement = {
  /** Whether the counter was incremented. */
  incremented: boolean;
  /** The counter after the call: unchanged when it was not incremented. */
  count: number;
};
