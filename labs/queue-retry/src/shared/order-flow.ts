import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { OrderJobData } from './queue';
import { TraceEvent } from './trace';

export interface OrderFlowDeps {
  pool: Pool;
  queue: Queue<OrderJobData>;
  dlq: Queue<OrderJobData>;
  publish: (runId: string, event: Omit<TraceEvent, 'ts' | 'runId'>) => Promise<void>;
  runTtlHours: number;
  log: (obj: object) => void;
}

export interface CreateOrderInput {
  orderId: string;
  failMode?: string;
}

export interface RedriveInput {
  orderId?: string;
  failMode?: string;
}

export interface CreateRunOptions {
  maxActiveRuns?: number;
}

export interface CreateOrderOptions {
  maxOrdersPerRun?: number;
}

export class LimitReachedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LimitReachedError';
  }
}

const UPSERT_ORDER_SQL = `INSERT INTO orders (run_id, order_id, status, attempts, updated_at)
  VALUES ($1, $2, 'queued', 0, now())
  ON CONFLICT (run_id, order_id)
  DO UPDATE SET status = 'queued', attempts = 0, last_error = NULL, updated_at = now()`;

export function createOrderFlow(deps: OrderFlowDeps) {
  return {
    async createRun(options: CreateRunOptions = {}) {
      const runId = randomUUID();
      const expiresAt = new Date(Date.now() + deps.runTtlHours * 3_600_000);

      if (options.maxActiveRuns === undefined) {
        await deps.pool.query('INSERT INTO runs (id, expires_at) VALUES ($1, $2)', [
          runId,
          expiresAt,
        ]);
        return { runId };
      }

      // Serialize the count + insert so concurrent callers cannot both win a slot.
      const client = await deps.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtext('active_runs'))");
        const { rows } = await client.query(
          'SELECT COUNT(*)::int AS n FROM runs WHERE expires_at > now()',
        );
        if (rows[0].n >= options.maxActiveRuns) {
          await client.query('ROLLBACK');
          throw new LimitReachedError('Too many active runs');
        }
        await client.query('INSERT INTO runs (id, expires_at) VALUES ($1, $2)', [
          runId,
          expiresAt,
        ]);
        await client.query('COMMIT');
        return { runId };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },

    async createOrder(runId: string, input: CreateOrderInput, options: CreateOrderOptions = {}) {
      const correlationId = randomUUID();
      const jobId = randomUUID();
      const orderId = input.orderId;
      const failMode = input.failMode ?? 'none';

      if (options.maxOrdersPerRun !== undefined) {
        // Lock the run row so the count and insert are atomic per run.
        const client = await deps.pool.connect();
        try {
          await client.query('BEGIN');
          const run = await client.query('SELECT id FROM runs WHERE id = $1 FOR UPDATE', [runId]);
          if (run.rowCount === 0) {
            await client.query('ROLLBACK');
            throw new Error('run not found');
          }
          const { rows } = await client.query(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE order_id = $2)::int AS same
             FROM orders
             WHERE run_id = $1`,
            [runId, orderId],
          );
          const total = rows[0].total;
          const same = rows[0].same;
          // Re-enqueueing an existing order does not consume a new slot.
          if (same === 0 && total >= options.maxOrdersPerRun) {
            await client.query('ROLLBACK');
            throw new LimitReachedError('Too many orders in run');
          }
          await client.query(UPSERT_ORDER_SQL, [runId, orderId]);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        } finally {
          client.release();
        }
      } else {
        await deps.pool.query(UPSERT_ORDER_SQL, [runId, orderId]);
      }

      await deps.publish(runId, { type: 'enqueued', correlationId, orderId, jobId });
      await deps.queue.add(
        'process-order',
        { runId, orderId, correlationId, failMode },
        { jobId },
      );
      deps.log({
        msg: 'order enqueued',
        type: 'enqueued',
        runId,
        orderId,
        correlationId,
        jobId,
      });

      return { jobId, correlationId };
    },

    async getRun(runId: string) {
      const { rows } = await deps.pool.query(
        `SELECT o.order_id, o.status, o.attempts, o.last_error, o.updated_at,
                COUNT(e.id)::int AS effect_count
         FROM orders o
         LEFT JOIN order_effects e
           ON e.run_id = o.run_id AND e.order_id = o.order_id
         WHERE o.run_id = $1
         GROUP BY o.run_id, o.order_id, o.status, o.attempts, o.last_error, o.updated_at
         ORDER BY o.order_id`,
        [runId],
      );

      return {
        runId,
        orders: rows.map((row) => ({
          orderId: row.order_id,
          status: row.status,
          attempts: row.attempts,
          lastError: row.last_error,
          updatedAt: row.updated_at,
          effectCount: row.effect_count,
        })),
      };
    },

    async getDlq(runId: string) {
      const jobs = await deps.dlq.getJobs(['waiting', 'failed', 'delayed'], 0, -1, true);
      const mine = jobs.filter((job) => job.data.runId === runId);

      return {
        runId,
        jobs: mine.map((job) => ({
          jobId: job.id,
          orderId: job.data.orderId,
          correlationId: job.data.correlationId,
          failMode: job.data.failMode,
          error: job.data.error,
        })),
      };
    },

    async redrive(runId: string, input: RedriveInput = {}) {
      const jobs = await deps.dlq.getJobs(['waiting', 'failed', 'delayed'], 0, -1, true);
      const toRedrive = jobs.filter(
        (job) =>
          job.data.runId === runId && (!input.orderId || job.data.orderId === input.orderId),
      );

      const redriven: string[] = [];
      for (const job of toRedrive) {
        const { orderId } = job.data;
        const correlationId = randomUUID();
        const jobId = `redrive-${String(job.id).replace(/:/g, '-')}`;
        const failMode = input.failMode ?? 'none';

        await deps.pool.query(
          `UPDATE orders
           SET status = 'queued', attempts = 0, last_error = NULL, updated_at = now()
           WHERE run_id = $1 AND order_id = $2 AND status = 'dead'`,
          [runId, orderId],
        );
        await deps.publish(runId, {
          type: 'redriven',
          correlationId,
          orderId,
          jobId,
        });
        await deps.queue.add(
          'process-order',
          { runId, orderId, correlationId, failMode },
          { jobId },
        );
        try {
          await job.remove();
        } catch (err) {
          deps.log({
            // Expected when a concurrent redrive removed it first; also logs real Redis errors.
            msg: 'dlq job remove failed',
            jobId: job.id,
            err: String(err),
          });
        }
        redriven.push(orderId);
      }

      return { redriven };
    },
  };
}
