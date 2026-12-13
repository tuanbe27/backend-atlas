import { pool, type Executor } from './db';
export const counters = [
  'orders_written','outbox_published','outbox_publish_failed','relay_failovers','messages_consumed',
  'projection_applied','duplicate_skipped','stale_skipped','version_gap','consumer_retries',
  'dlt_written','rebalances','tombstones_published',
] as const;
export async function inc(runId: string, name: typeof counters[number], client: Executor = pool) {
  if (!counters.includes(name)) throw new Error('Invalid counter');
  await client.query('UPDATE run_metrics SET ' + name + '=' + name + '+1 WHERE run_id=$1', [runId]);
}
