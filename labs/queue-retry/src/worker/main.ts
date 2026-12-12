import { Worker } from 'bullmq';
import { Pool } from 'pg';
import pino from 'pino';
import { getConfig } from '../shared/config';
import { ORDERS_QUEUE, OrderJobData, redisConnection } from '../shared/queue';

const config = getConfig();
const logger = pino({ level: 'info' });
const pool = new Pool({ connectionString: config.databaseUrl });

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
      if (inserted) {
        logger.info({
          msg: 'effect written',
          type: 'effect_written',
          runId,
          orderId,
          correlationId,
          jobId: job.id,
          attempt,
          durationMs,
        });
      } else {
        logger.info({
          msg: 'effect duplicate skipped',
          type: 'effect_duplicate_skipped',
          runId,
          orderId,
          correlationId,
          jobId: job.id,
          attempt,
          durationMs,
        });
      }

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
    } finally {
      client.release();
    }
  },
  { connection: redisConnection(config.redisUrl) },
);

async function shutdown(signal: string) {
  logger.info({ msg: 'worker shutting down', signal });
  await worker.close();
  await pool.end();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

logger.info({ msg: 'worker started' });
