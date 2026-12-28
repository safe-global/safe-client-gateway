// SPDX-License-Identifier: FSL-1.1-MIT
import { createHash } from 'node:crypto';
import memoize from 'lodash/memoize';
import { ErrorReply } from 'redis';
import type { RedisClientType } from '#/datasources/cache/cache.module';

// Bounded by the number of scripts in this folder.
const getSha1 = memoize((script: string): string =>
  createHash('sha1').update(script).digest('hex'),
);

/**
 * Runs a script by its digest, so its source only travels to a Redis server
 * that does not hold it yet.
 */
export async function runScript(
  client: RedisClientType,
  script: string,
  options: { keys: Array<string>; arguments: Array<string> },
): Promise<unknown> {
  try {
    return await client.evalSha(getSha1(script), options);
  } catch (error) {
    if (error instanceof ErrorReply && error.message.startsWith('NOSCRIPT')) {
      return await client.eval(script, options);
    }
    throw error;
  }
}
