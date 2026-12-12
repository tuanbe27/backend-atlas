import { Redis } from 'ioredis';

export type TraceEventType =
  | 'received'
  | 'duplicate_delivery'
  | 'enqueued'
  | 'enqueue_failed'
  | 'replayed_from_inbox'
  | 'processing'
  | 'processed'
  | 'skipped_no_change'
  | 'skipped_stale'
  | 'ignored_topic'
  | 'retried'
  | 'dlq'
  | 'dlq_replayed';

export interface TraceEvent {
  ts: string;
  runId: string;
  type: TraceEventType;
  webhookId?: string;
  topic?: string;
  orderId?: string;
  jobId?: string;
  attempt?: number;
  durationMs?: number;
  error?: string;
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
