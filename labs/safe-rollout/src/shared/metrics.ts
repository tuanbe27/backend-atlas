import { pool, type Executor } from './db';

export const counters = [
  'flag_on','flag_off','provider_ok','provider_rejected','refresh_calls','refresh_waited',
  'refresh_failed_retryable','reauth_required','stale_write_skipped','migrated','verify_failed',
  'replayed','migration_failed','auto_rollbacks','halted',
] as const;
export type Counter = typeof counters[number];
export async function bump(runId: string, name: Counter, amount = 1, client: Executor = pool) {
  if (!counters.includes(name)) throw new Error('Unexpected counter');
  await client.query('UPDATE run_metrics SET '+ name +' = '+ name +' + $2 WHERE run_id=$1', [runId, amount]);
}
