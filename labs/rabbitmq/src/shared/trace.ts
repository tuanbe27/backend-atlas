import { pool, type Executor } from './db';

export const traceChannel = 'rabbitmq_lab_trace';
export const traceTypes = [
  'published', 'confirmed', 'returned_unroutable', 'delivered', 'acked', 'nacked',
  'duplicate_skipped', 'retry_scheduled', 'dead_lettered', 'parked', 'consumer_cancelled',
] as const;
export type TraceType = typeof traceTypes[number];
export type TraceEvent = { runId: string; type: TraceType; ts: string } & Record<string, unknown>;

export async function emit(runId: string, type: TraceType, fields: Record<string, unknown> = {},
  client: Executor = pool) {
  // Producers pass only selected evidence fields, not headers/payload wholesale.
  await client.query('SELECT pg_notify($1,$2)', [
    traceChannel, JSON.stringify({ ...fields, runId, type, ts: new Date().toISOString() }),
  ]);
}
export const counters = [
  'published', 'confirmed', 'unroutable', 'delivered', 'acked', 'nacked',
  'duplicate_skipped', 'retry_scheduled', 'dead_lettered', 'parked', 'consumer_cancelled',
] as const;
export async function bump(runId: string, key: typeof counters[number], client: Executor = pool) {
  if (!counters.includes(key)) throw new Error('Invalid counter');
  await client.query('UPDATE rabbit_metrics SET ' + key + '=' + key + '+1 WHERE run_id=$1', [runId]);
}
