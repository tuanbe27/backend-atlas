import { Queue, QueueEvents } from 'bullmq';
import { Pool } from 'pg';
import pino from 'pino';
import { ORDERS_QUEUE, OrderJobData, redisConnection, retryDelayMs } from './queue';
import { TraceEvent } from './trace';

export interface QueueEventsHandlerDeps {
  pool: Pool;
  queue: Queue<OrderJobData>;
  dlq: Queue<OrderJobData>;
  publish: (runId: string, event: Omit<TraceEvent, 'ts' | 'runId'>) => Promise<void>;
  redisUrl: string;
}

export interface QueueEventsHandlerContext {
  queueEvents: QueueEvents;
  close(): Promise<void>;
}

export function createQueueEventsHandler(
  deps: QueueEventsHandlerDeps,
  logger: pino.Logger = pino({ level: 'info' }),
): QueueEventsHandlerContext {
  const queueEvents = new QueueEvents(ORDERS_QUEUE, {
    connection: redisConnection(deps.redisUrl),
  });

  queueEvents.on('stalled', async ({ jobId }) => {
    try {
      const job = await deps.queue.getJob(jobId);
      if (!job) return;
      const { runId, orderId, correlationId } = job.data;
      await deps.publish(runId, {
        type: 'stalled',
        correlationId,
        orderId,
        jobId,
        attempt: job.attemptsMade,
      });
    } catch (err) {
      logger.error({ msg: 'stalled handler failed', err: String(err), jobId });
    }
  });

  queueEvents.on('delayed', async ({ jobId }) => {
    try {
      const job = await deps.queue.getJob(jobId);
      if (!job) return;
      // Only backoff retries go through 'delayed' in this lab; skip initial delays.
      if (job.attemptsMade === 0) return;
      const { runId, orderId, correlationId } = job.data;
      const delay = retryDelayMs(job.opts.backoff, job.attemptsMade);
      await deps.publish(runId, {
        type: 'retry_scheduled',
        correlationId,
        orderId,
        jobId,
        attempt: job.attemptsMade + 1,
        delay,
      });
    } catch (err) {
      logger.error({ msg: 'delayed handler failed', err: String(err), jobId });
    }
  });

  // The API only mirrors BullMQ state as trace events; moving a job to the DLQ
  // and marking the order as dead is the worker's responsibility (P4-7).
  queueEvents.on('failed', async ({ jobId, failedReason }) => {
    try {
      const job = await deps.queue.getJob(jobId);
      if (!job) return;
      const { runId, orderId, correlationId } = job.data;
      await deps.publish(runId, {
        type: 'failed',
        correlationId,
        orderId,
        jobId,
        attempt: job.attemptsMade,
        error: failedReason,
      });
    } catch (err) {
      logger.error({ msg: 'failed handler failed', err: String(err), jobId });
    }
  });

  return {
    queueEvents,
    async close() {
      await queueEvents.close();
    },
  };
}
