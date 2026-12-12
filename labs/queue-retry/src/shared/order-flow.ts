import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import {
  CreateOrderOptions,
  CreateRunOptions,
  LimitReachedError,
  createRunInDb,
  getRunFromDb,
  upsertOrderInDb,
} from './order-store';
import { OrderJobData } from './queue';
import { TraceEvent } from './trace';

export { CreateOrderOptions, CreateRunOptions, LimitReachedError };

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
    async createRun(options: CreateRunOptions = {}) {
      return createRunInDb(deps.pool, deps.runTtlHours, options);
    },

    async createOrder(runId: string, input: CreateOrderInput, options: CreateOrderOptions = {}) {
      const correlationId = randomUUID();
      const jobId = randomUUID();
      const orderId = input.orderId;
      const failMode = input.failMode ?? 'none';

      await upsertOrderInDb(deps.pool, runId, orderId, options);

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
      return getRunFromDb(deps.pool, runId);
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
