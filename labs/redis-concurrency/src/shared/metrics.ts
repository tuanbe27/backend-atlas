export const counters = [
  'cache_hit', 'cache_miss', 'db_queries', 'cache_set', 'invalidated',
  'rebuild_lock_acquired', 'rebuild_wait', 'lock_acquired', 'lock_busy',
  'release_not_owner', 'fence_rejected', 'rate_allowed', 'rate_limited',
] as const;

export type Counter = typeof counters[number];
