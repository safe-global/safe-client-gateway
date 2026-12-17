// SPDX-License-Identifier: FSL-1.1-MIT

// A counter that expired meanwhile stays absent instead of reappearing, without a TTL, at -1.
export const DECREMENT_IF_EXISTS_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  return redis.call('DECR', KEYS[1])
end
return 0
`;
