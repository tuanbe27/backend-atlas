import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { getConfig } from '../shared/config';
import { createOrderFlow } from '../shared/order-flow';
import { ORDERS_QUEUE, OrderJobData, redisConnection } from '../shared/queue';
import { TraceEvent } from '../shared/trace';
import { CreateOrderDto } from './dto/create-order.dto';
import { TraceService } from './trace.service';

@Injectable()
export class RunsService implements OnApplicationShutdown {
  private readonly config = getConfig();
  private readonly pool: Pool;
  private readonly queue: Queue<OrderJobData>;
  private readonly flow;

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
    this.flow = createOrderFlow({
      pool: this.pool,
      queue: this.queue,
      publish: (runId, event: Omit<TraceEvent, 'ts' | 'runId'>) =>
        this.trace.publish(runId, event),
      runTtlHours: this.config.runTtlHours,
      log: (obj) => this.logger.info(obj),
    });
  }

  async onApplicationShutdown() {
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
}
