import { HttpException, HttpStatus, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { cleanupExpiredRuns } from '../shared/cleanup';
import { getConfig } from '../shared/config';
import { createOrderFlow } from '../shared/order-flow';
import { createQueueEventsHandler } from '../shared/queue-events';
import {
  ORDERS_DLQ,
  ORDERS_QUEUE,
  ORDERS_QUEUE_DEFAULT_JOB_OPTIONS,
  OrderJobData,
  redisConnection,
} from '../shared/queue';
import { TraceEvent } from '../shared/trace';
import { CreateOrderDto } from './dto/create-order.dto';
import { RedriveDto } from './dto/redrive.dto';
import { TraceService } from './trace.service';

@Injectable()
export class RunsService implements OnApplicationShutdown {
  private readonly config = getConfig();
  private readonly pool: Pool;
  private readonly queue: Queue<OrderJobData>;
  private readonly dlq: Queue<OrderJobData>;
  private readonly flow;
  private readonly queueEventsHandler;
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor(
    private readonly logger: PinoLogger,
    private readonly trace: TraceService,
  ) {
    this.pool = new Pool({ connectionString: this.config.databaseUrl });
    this.queue = new Queue<OrderJobData>(ORDERS_QUEUE, {
      connection: redisConnection(this.config.redisUrl),
      defaultJobOptions: ORDERS_QUEUE_DEFAULT_JOB_OPTIONS,
    });
    this.dlq = new Queue<OrderJobData>(ORDERS_DLQ, {
      connection: redisConnection(this.config.redisUrl),
    });

    this.flow = createOrderFlow({
      pool: this.pool,
      queue: this.queue,
      dlq: this.dlq,
      publish: (runId, event: Omit<TraceEvent, 'ts' | 'runId'>) =>
        this.trace.publish(runId, event),
      runTtlHours: this.config.runTtlHours,
      log: (obj) => this.logger.info(obj),
    });

    this.queueEventsHandler = createQueueEventsHandler({
      pool: this.pool,
      queue: this.queue,
      dlq: this.dlq,
      publish: (runId, event) => this.trace.publish(runId, event),
      redisUrl: this.config.redisUrl,
    });

    this.cleanupTimer = setInterval(() => {
      void cleanupExpiredRuns(this.pool, this.dlq)
        .then((result) => {
          if (result.runs > 0 || result.dlqJobs > 0) {
            this.logger.info({ msg: 'cleanup done', ...result });
          }
        })
        .catch((err) => this.logger.error({ msg: 'cleanup failed', err: String(err) }));
    }, this.config.cleanupIntervalMs);
  }

  async onApplicationShutdown() {
    clearInterval(this.cleanupTimer);
    await this.queueEventsHandler.close();
    await this.dlq.close();
    await this.queue.close();
    await this.pool.end();
  }

  private assertLiveEnabled() {
    if (!this.config.liveLabEnabled) {
      throw new HttpException('Live lab is disabled', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  async createRun() {
    this.assertLiveEnabled();
    const { rows } = await this.pool.query(
      'SELECT COUNT(*)::int AS n FROM runs WHERE expires_at > now()',
    );
    if (rows[0].n >= this.config.maxActiveRuns) {
      throw new HttpException('Too many active runs', HttpStatus.TOO_MANY_REQUESTS);
    }
    return this.flow.createRun();
  }

  async createOrder(runId: string, dto: CreateOrderDto) {
    this.assertLiveEnabled();
    const { rows } = await this.pool.query(
      'SELECT COUNT(*)::int AS n FROM orders WHERE run_id = $1',
      [runId],
    );
    if (rows[0].n >= this.config.maxOrdersPerRun) {
      throw new HttpException('Too many orders in run', HttpStatus.TOO_MANY_REQUESTS);
    }
    return this.flow.createOrder(runId, dto);
  }

  getRun(runId: string) {
    return this.flow.getRun(runId);
  }

  getDlq(runId: string) {
    return this.flow.getDlq(runId);
  }

  async redrive(runId: string, dto: RedriveDto) {
    this.assertLiveEnabled();
    return this.flow.redrive(runId, dto);
  }
}
