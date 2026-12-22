// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';

// Read, compare and increment in one step, so concurrent callers can never take
// the counter past the limit. The expiry is only set when the hash has none, so
// the window is fixed from the first increment.
export const INCREMENT_IF_BELOW_SCRIPT = `
local count = tonumber(redis.call('HGET', KEYS[1], ARGV[1])) or 0
if count >= tonumber(ARGV[2]) then
  return {0, count}
end
count = redis.call('HINCRBY', KEYS[1], ARGV[1], 1)
redis.call('EXPIRE', KEYS[1], ARGV[3], 'NX')
return {1, count}
`;

/** `[1 when incremented else 0, the counter after the call]` */
export const IncrementIfBelowReplySchema = z.tuple([z.number(), z.number()]);
