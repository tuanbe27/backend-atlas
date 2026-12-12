import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { getConfig } from '../shared/config';
import { ORDERS_QUEUE, OrderJobData, redisConnection } from '../shared/queue';
import { CreateOrderDto } from './dto/create-order.dto';
import { TraceService } from './trace.service';

@Injectable()
export class RunsService implements OnApplicationShutdown {
  private readonly config = getConfig();
  private readonly pool: Pool;
  private readonly queue: Queue<OrderJobData>;

  constructor(
    private readonly logger: PinoLogger,
    private readonly trace: TraceService,
  ) {
    this.pool = new Pool({ connectionString: this.config.databaseUrl });
    this.queue = new Queue<OrderJobData>(ORDERS_QUEUE, {
      connection: redisConnection(this.config.redisUrl),
      defaultJobOptions: {
        attempts: 4,
        backoff: { type: 'exponential', delay: 500 },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 100 },
      },
    });
  }

  async onApplicationShutdown() {
    await this.queue.close();
    await this.pool.end();
  }

  async createRun() {
    const runId = randomUUID();
    const expiresAt = new Date(Date.now() + this.config.runTtlHours * 3_600_000);

    await this.pool.query('INSERT INTO runs (id, expires_at) VALUES ($1, $2)', [
      runId,
      expiresAt,
    ]);

    return { runId };
  }

  async createOrder(runId: string, dto: CreateOrderDto) {
    const correlationId = randomUUID();
    const jobId = randomUUID();
    const orderId = dto.orderId;
    const failMode = dto.failMode ?? 'none';

    await this.pool.query(
      `INSERT INTO orders (run_id, order_id, status, attempts, updated_at)
       VALUES ($1, $2, 'queued', 0, now())
       ON CONFLICT (run_id, order_id)
       DO UPDATE SET status = 'queued', attempts = 0, last_error = NULL, updated_at = now()`,
      [runId, orderId],
    );

    await this.trace.publish(runId, {
      type: 'enqueued',
      correlationId,
      orderId,
      jobId,
    });

    await this.queue.add(
      'process-order',
      { runId, orderId, correlationId, failMode },
      { jobId },
    );

    this.logger.info({
      msg: 'order enqueued',
      type: 'enqueued',
      runId,
      orderId,
      correlationId,
      jobId,
    });

    return { jobId, correlationId };
  }

  async getRun(runId: string) {
    const { rows } = await this.pool.query(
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
  }
}
