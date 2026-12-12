import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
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
  }

  async onApplicationShutdown() {
    await this.queueEventsHandler.close();
    await this.dlq.close();
    await this.queue.close();
    await this.pool.end();
  }

  createRun() {
    return this.flow.createRun();
  }

  createOrder(runId: string, dto: CreateOrderDto) {
    return this.flow.createOrder(runId, dto);
  }

  getRun(runId: string) {
    return this.flow.getRun(runId);
  }

  getDlq(runId: string) {
    return this.flow.getDlq(runId);
  }

  redrive(runId: string, dto: RedriveDto) {
    return this.flow.redrive(runId, dto);
  }
}
