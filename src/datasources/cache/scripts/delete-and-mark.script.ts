// SPDX-License-Identifier: FSL-1.1-MIT
import { ErrorReply } from 'redis';
import { z } from 'zod';

/**
 * Deletes cache keys and records when each one was invalidated.
 *
 * KEYS: cache key, marker key, cache key, marker key, ...
 * ARGV: marker TTL in seconds (not positive: no marker), then the invalidation
 * time of each cache key.
 *
 * Returns the deleted count of each cache key, or the error that refused its
 * marker. A refused marker leaves the deletes and the other markers in place.
 */
export const DELETE_AND_MARK_SCRIPT = `
local ttl = tonumber(ARGV[1])

local function mark(markerKey, invalidationTime)
  local value = redis.pcall('HGET', markerKey, '')
  if type(value) == 'table' and value.err then
    -- Bound the lifetime of a malformed marker.
    if string.match(value.err, '^WRONGTYPE') then
      redis.call('EXPIRE', markerKey, ttl, 'NX')
    end
    return value
  end
  -- A delayed invalidation cannot roll back a newer marker.
  local current = tonumber(value)
  if current and current >= tonumber(invalidationTime) then
    return nil
  end
  local written = redis.pcall('HSET', markerKey, '', invalidationTime)
  if type(written) == 'table' and written.err then
    return written
  end
  redis.call('EXPIRE', markerKey, ttl)
  return nil
end

local results = {}
for i = 1, #KEYS, 2 do
  results[(i + 1) / 2] = redis.call('UNLINK', KEYS[i])
end
if ttl > 0 then
  for i = 1, #KEYS, 2 do
    local index = (i + 1) / 2
    local failure = mark(KEYS[i + 1], ARGV[index + 1])
    if failure then
      results[index] = failure
    end
  end
end
return results
`;

export const DeleteAndMarkReplySchema = z.array(
  z.union([z.number(), z.instanceof(ErrorReply)]),
);
