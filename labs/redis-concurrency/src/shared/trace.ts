export type TraceEventType =
  | 'cache_hit' | 'cache_miss' | 'db_query' | 'cache_set' | 'cache_invalidated'
  | 'rebuild_lock_acquired' | 'rebuild_wait' | 'rebuild_timeout'
  | 'lock_acquired' | 'lock_busy' | 'lock_expired_during_work' | 'fence_rejected'
  | 'sync_applied' | 'release_not_owner' | 'rate_allowed' | 'rate_limited';

export interface TraceEvent {
  ts: string;
  runId: string;
  type: TraceEventType;
  [key: string]: unknown;
}

export const traceChannel = (runId: string) => `rc:{${runId}}:trace`;
