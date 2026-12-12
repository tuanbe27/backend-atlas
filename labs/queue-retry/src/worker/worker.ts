import { Queue, QueueEvents, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import pino from 'pino';
import { ORDERS_QUEUE, OrderJobData, redisConnection } from '../shared/queue';
import { publishTraceEvent } from '../shared/trace';

export interface OrderWorkerContext {
  worker: Worker<OrderJobData>;
  close(): Promise<void>;
}

export function createOrderWorker(
  databaseUrl: string,
  redisUrl: string,
  logger: pino.Logger = pino({ level: 'info' }),
): OrderWorkerContext {
  const pool = new Pool({ connectionString: databaseUrl });
  const pub = new Redis(redisUrl);
  const queue = new Queue<OrderJobData>(ORDERS_QUEUE, {
    connection: redisConnection(redisUrl),
  });

  const worker = new Worker<OrderJobData>(
    ORDERS_QUEUE,
    async (job) => {
      const startedAt = Date.now();
      const { runId, orderId, correlationId, failMode } = job.data;
      const attempt = job.attemptsMade + 1;

      logger.info({
        msg: 'job started',
        type: 'started',
        runId,
        orderId,
        correlationId,
        jobId: job.id,
        attempt,
        failMode,
      });
      await publishTraceEvent(pub, runId, {
        type: 'started',
        correlationId,
        orderId,
        jobId: job.id,
        attempt,
      });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let inserted = false;
        try {
          const insertResult = await client.query(
            `INSERT INTO order_effects (run_id, order_id, job_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (run_id, order_id) DO NOTHING
             RETURNING id`,
            [runId, orderId, job.id],
          );
          inserted = (insertResult.rowCount ?? 0) > 0;

          await client.query(
            `UPDATE orders
             SET status = 'done', attempts = $3, last_error = NULL, updated_at = now()
             WHERE run_id = $1 AND order_id = $2`,
            [runId, orderId, attempt],
          );

          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }

        const durationMs = Date.now() - startedAt;
        const eventType = inserted ? 'effect_written' : 'effect_duplicate_skipped';
        logger.info({
          msg: inserted ? 'effect written' : 'effect duplicate skipped',
          type: eventType,
          runId,
          orderId,
          correlationId,
          jobId: job.id,
          attempt,
          durationMs,
        });
        await publishTraceEvent(pub, runId, {
          type: eventType,
          correlationId,
          orderId,
          jobId: job.id,
          attempt,
          durationMs,
        });

        logger.info({
          msg: 'job completed',
          type: 'completed',
          runId,
          orderId,
          correlationId,
          jobId: job.id,
          attempt,
          durationMs,
        });
        await publishTraceEvent(pub, runId, {
          type: 'completed',
          correlationId,
          orderId,
          jobId: job.id,
          attempt,
          durationMs,
        });
      } finally {
        client.release();
      }
    },
    { connection: redisConnection(redisUrl) },
  );

  const queueEvents = new QueueEvents(ORDERS_QUEUE, {
    connection: redisConnection(redisUrl),
  });

  queueEvents.on('stalled', async ({ jobId }) => {
    const job = await queue.getJob(jobId);
    if (!job) return;
    const { runId, orderId, correlationId } = job.data;
    await publishTraceEvent(pub, runId, {
      type: 'stalled',
      correlationId,
      orderId,
      jobId,
      attempt: job.attemptsMade,
    });
  });

  queueEvents.on('failed', async ({ jobId }) => {
    const job = await queue.getJob(jobId);
    if (!job) return;
    const { runId, orderId, correlationId } = job.data;
    // P4-2 will split a final (attempts-exhausted) failure into `dead_lettered`.
    await publishTraceEvent(pub, runId, {
      type: 'retry_scheduled',
      correlationId,
      orderId,
      jobId,
      attempt: job.attemptsMade,
    });
  });

  return {
    worker,
    async close() {
      await worker.close();
      await queueEvents.close();
      await queue.close();
      pub.disconnect();
      await pool.end();
    },
  };
}
