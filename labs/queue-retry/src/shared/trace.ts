import { Redis } from 'ioredis';

export type TraceEventType =
  | 'enqueued'
  | 'started'
  | 'retry_scheduled'
  | 'effect_written'
  | 'effect_duplicate_skipped'
  | 'completed'
  | 'failed'
  | 'dead_lettered'
  | 'redriven'
  | 'stalled'
  | 'worker_crashed'
  | 'delete_skipped';

export interface TraceEvent {
  ts: string;
  runId: string;
  correlationId: string;
  jobId?: string;
  orderId?: string;
  type: TraceEventType;
  attempt?: number;
  receiveCount?: number;
  durationMs?: number;
  error?: string;
  delay?: number;
}

export function traceChannel(runId: string): string {
  return `trace:${runId}`;
}

export function buildTraceEvent(
  runId: string,
  event: Omit<TraceEvent, 'ts' | 'runId'>,
): TraceEvent {
  return { ts: new Date().toISOString(), runId, ...event };
}

export async function publishTraceEvent(
  pub: Redis,
  runId: string,
  event: Omit<TraceEvent, 'ts' | 'runId'>,
): Promise<void> {
  await pub.publish(traceChannel(runId), JSON.stringify(buildTraceEvent(runId, event)));
}
