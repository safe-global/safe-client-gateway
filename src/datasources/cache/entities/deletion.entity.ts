// SPDX-License-Identifier: FSL-1.1-MIT

/** A cache key waiting for the script call that deletes it. */
export type Deletion = {
  key: string;
  invalidationTimeMs: number;
  refuseForMs: number;
  resolve: (deletedCount: number) => void;
  reject: (error: unknown) => void;
};
