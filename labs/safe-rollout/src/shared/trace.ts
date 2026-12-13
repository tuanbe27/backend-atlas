import { pool, type Executor } from './db';

export const traceTypes = [
  'flag_changed','flag_evaluated','provider_ok','provider_rejected','refresh_started','refresh_waited',
  'refresh_succeeded','refresh_retry','refresh_failed','reauth_required','stale_write_skipped',
  'migration_skipped','migration_exchanged','migration_verified','migration_verify_failed',
  'migration_replayed','migration_failed','rollback_triggered','migration_halted',
] as const;
export type TraceType = typeof traceTypes[number];
export type TraceEvent = { runId: string; ts: string; type: TraceType } & Record<string, unknown>;
export const traceChannel = 'safe_rollout_trace';
const privateValue = /(?:sr_(?:access|refresh|legacy)_[a-f0-9]{32,}|shpat_[a-z0-9]{12,})/i;
export function assertNoSyntheticToken(value: string) {
  if (privateValue.test(value)) throw new Error('Synthetic credential detected in trace evidence');
}
export async function emit(runId: string, type: TraceType, fields: Record<string, unknown> = {}, client: Executor = pool) {
  const event = JSON.stringify({ ...fields, runId, type, ts: new Date().toISOString() });
  assertNoSyntheticToken(event);
  await client.query('SELECT pg_notify($1, $2)', [traceChannel, event]);
}
