// SPDX-License-Identifier: FSL-1.1-MIT
import type { DataSource, QueryRunner } from 'typeorm';
import { waitMilliseconds } from '#/__tests__/util/retry';

const LOCK_POLL_INTERVAL_MS = 10;

/**
 * Resolves once another connection waits on a lock `holder` holds. Throws if
 * `call` settles or `signal` aborts first, so a call that never waits fails
 * clearly instead of racing the holder.
 */
export async function waitUntilBlockedBy(args: {
  dataSource: DataSource;
  holder: QueryRunner;
  call: Promise<unknown>;
  signal: AbortSignal;
}): Promise<void> {
  const [{ pid }]: Array<{ pid: number }> = await args.holder.query(
    'SELECT pg_backend_pid() AS pid',
  );
  let settled = false;
  args.call.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  while (!settled) {
    args.signal.throwIfAborted();
    const rows: Array<{ count: number }> = await args.dataSource.query(
      `SELECT count(*)::int AS count FROM pg_stat_activity
       WHERE $1 = ANY(pg_blocking_pids(pid))`,
      [pid],
    );
    if (rows[0].count > 0) {
      return;
    }
    await waitMilliseconds(LOCK_POLL_INTERVAL_MS);
  }
  throw new Error('The call finished without waiting on the lock.');
}
