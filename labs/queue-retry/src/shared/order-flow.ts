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

export function createOrderFlow(deps: OrderFlowDeps) {
  return {
    async createRun() {
      const runId = randomUUID();
      const expiresAt = new Date(Date.now() + deps.runTtlHours * 3_600_000);
      await deps.pool.query('INSERT INTO runs (id, expires_at) VALUES ($1, $2)', [
        runId,
        expiresAt,
      ]);
      return { runId };
    },

    async createOrder(runId: string, input: CreateOrderInput) {
      const correlationId = randomUUID();
      const jobId = randomUUID();
      const orderId = input.orderId;
      const failMode = input.failMode ?? 'none';

      await deps.pool.query(
        `INSERT INTO orders (run_id, order_id, status, attempts, updated_at)
         VALUES ($1, $2, 'queued', 0, now())
         ON CONFLICT (run_id, order_id)
         DO UPDATE SET status = 'queued', attempts = 0, last_error = NULL, updated_at = now()`,
        [runId, orderId],
      );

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
        const correlationId = randomUUID();
        const jobId = randomUUID();
        const failMode = input.failMode ?? 'none';

        await deps.publish(runId, {
          type: 'redriven',
          correlationId,
          orderId: job.data.orderId,
          jobId,
        });
        await deps.queue.add(
          'process-order',
          { runId, orderId: job.data.orderId, correlationId, failMode },
          { jobId },
        );
        redriven.push(job.data.orderId);
      }

      return { redriven };
    },
  };
}
