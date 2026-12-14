import { pool, type Executor } from './db';
import { notify, type TraceType } from './trace-protocol';
export { traceChannel, type TraceEvent } from './trace-protocol';

export async function emit(runId: string, type: TraceType, fields: Record<string, unknown> = {},
  client: Executor = pool) {
  await notify(client, runId, type, fields);
}

export const counters = [
  'published', 'confirmed', 'unroutable', 'delivered', 'acked', 'nacked',
  'duplicate_skipped', 'retry_scheduled', 'dead_lettered', 'parked', 'consumer_cancelled',
] as const;
export async function bump(runId: string, key: typeof counters[number], client: Executor = pool) {
  if (!counters.includes(key)) throw new Error('Invalid counter');
  await client.query('UPDATE rabbit_metrics SET ' + key + '=' + key + '+1 WHERE run_id=$1', [runId]);
}
