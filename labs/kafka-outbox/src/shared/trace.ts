import { pool, type Executor } from './db';
import { config } from './config';
export const traceChannel = 'kafka_outbox_trace';
export type TraceEvent = {runId: string; type: string; ts: string; instanceId: string} & Record<string, unknown>;
export function assertSafe(s: string) {
  if (/password|postgres(?:ql)?:\/\/|(?:access|refresh)_token|secret|api[_-]?key/i.test(s)) {
    throw new Error('Disallowed trace or log data');
  }
}
export async function emit(runId: string, type: string, fields: Record<string, unknown> = {}, client: Executor = pool) {
  const event = JSON.stringify({ instanceId: config.instanceId, ...fields, runId, type, ts: new Date().toISOString() });
  assertSafe(event);
  await client.query('SELECT pg_notify($1,$2)', [traceChannel, event]);
}
