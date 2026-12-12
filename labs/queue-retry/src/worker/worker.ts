import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import pino from 'pino';
import { ORDERS_QUEUE, OrderJobData, parseFailMode, redisConnection } from '../shared/queue';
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

  const worker = new Worker<OrderJobData>(
    ORDERS_QUEUE,
    async (job) => {
      const startedAt = Date.now();
      const { runId, orderId, correlationId, failMode } = job.data;
      const attempt = job.attemptsMade + 1;
      const parsed = parseFailMode(failMode);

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

      // Fail before touching the DB.
      if (parsed.kind === 'permanent') {
        throw new Error('simulated permanent failure');
      }
      if (parsed.kind === 'transient' && job.attemptsMade < (parsed.n ?? 0)) {
        throw new Error(`simulated transient failure (attempt ${attempt} of ${parsed.n})`);
      }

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

          if (parsed.kind === 'throw-after-insert') {
            throw new Error('simulated failure after insert (test)');
          }

          await client.query(
            `UPDATE orders
             SET status = 'done',
                 attempts = CASE WHEN status = 'done' THEN attempts ELSE $3 END,
                 last_error = NULL,
                 updated_at = now()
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

        if (parsed.kind === 'crash-after-write') {
          const crashKey = `crash-once:${job.id}`;
          const alreadyCrashed = await pub.get(crashKey);
          if (alreadyCrashed !== '1') {
            await pub.set(crashKey, '1');
            await publishTraceEvent(pub, runId, {
              type: 'worker_crashed',
              correlationId,
              orderId,
              jobId: job.id,
              attempt,
            });
            logger.info({ msg: 'worker crashing after write', runId, orderId, jobId: job.id });
            process.exit(1);
          }
        }
      } finally {
        client.release();
      }
    },
    {
      connection: redisConnection(redisUrl),
      concurrency: 4,
      lockDuration: 5000,
      stalledInterval: 2000,
    },
  );

  return {
    worker,
    async close() {
      await worker.close();
      pub.disconnect();
      await pool.end();
    },
  };
}
