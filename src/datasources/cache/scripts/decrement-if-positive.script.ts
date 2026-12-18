// SPDX-License-Identifier: FSL-1.1-MIT

// Never creates the hash: a release that arrives after the window expired must
// not leave behind a counter without an expiry.
export const DECREMENT_IF_POSITIVE_SCRIPT = `
local count = tonumber(redis.call('HGET', KEYS[1], ARGV[1]))
if count and count > 0 then
  return redis.call('HINCRBY', KEYS[1], ARGV[1], -1)
end
return 0
`;
