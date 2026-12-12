import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { OrderJobData } from './queue';
import { TraceEvent } from './trace';

export interface DeadLetterJobLike {
  id?: string | number | null;
  attemptsMade: number;
  data: OrderJobData;
}

export interface DeadLetterDeps {
  pool: Pool;
  dlq: Queue<OrderJobData>;
  publish: (runId: string, event: Omit<TraceEvent, 'ts' | 'runId'>) => Promise<void>;
}

export function dlqJobId(jobId: string | number | null | undefined): string {
  // BullMQ 6 only permits ':' in custom ids made of exactly three segments,
  // so keep the stable 'dlq:<originalJobId>:' prefix plus a fixed suffix.
  return `dlq:${jobId ?? 'unknown'}:dead`;
}

export async function deadLetterJob(
  deps: DeadLetterDeps,
  job: DeadLetterJobLike,
  error: string,
): Promise<void> {
  const { runId, orderId, correlationId } = job.data;
  const attempt = job.attemptsMade;

  // Fixed job id makes repeated dead-letter calls idempotent in BullMQ.
  await deps.dlq.add(
    'dead-letter',
    { ...job.data, error },
    { jobId: dlqJobId(job.id) },
  );

  await deps.pool.query(
    `UPDATE orders
     SET status = 'dead', attempts = $3, last_error = $4, updated_at = now()
     WHERE run_id = $1 AND order_id = $2`,
    [runId, orderId, attempt, error],
  );

  await deps.publish(runId, {
    type: 'dead_lettered',
    correlationId,
    orderId,
    jobId: job.id != null ? String(job.id) : undefined,
    attempt,
    error,
  });
}
