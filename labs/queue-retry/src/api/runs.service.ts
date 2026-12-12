import {
  HttpException,
  HttpStatus,
  Injectable,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { SQSClient } from '@aws-sdk/client-sqs';
import { PinoLogger } from 'nestjs-pino';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { cleanupExpiredRuns, cleanupExpiredSqsRuns } from '../shared/cleanup';
import { getConfig } from '../shared/config';
import { createOrderFlow, LimitReachedError } from '../shared/order-flow';
import { createQueueEventsHandler } from '../shared/queue-events';
import {
  ORDERS_DLQ,
  ORDERS_QUEUE,
  ORDERS_QUEUE_DEFAULT_JOB_OPTIONS,
  OrderJobData,
  redisConnection,
} from '../shared/queue';
import { TraceEvent } from '../shared/trace';
import { createSqsClient, ensureSqsQueues } from '../sqs/sqs-client';
import { createSqsOrderFlow } from '../sqs/sqs-order-flow';
import { CreateOrderDto } from './dto/create-order.dto';
import { RedriveDto } from './dto/redrive.dto';
import { TraceService } from './trace.service';

type OrderFlow = ReturnType<typeof createOrderFlow> | ReturnType<typeof createSqsOrderFlow>;

@Injectable()
export class RunsService implements OnModuleInit, OnApplicationShutdown {
  private readonly config = getConfig();
  private readonly pool: Pool;
  private queue?: Queue<OrderJobData>;
  private dlq?: Queue<OrderJobData>;
  private queueEventsHandler?: ReturnType<typeof createQueueEventsHandler>;
  private sqs?: SQSClient;
  private flow!: OrderFlow;
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor(
    private readonly logger: PinoLogger,
    private readonly trace: TraceService,
  ) {
    this.pool = new Pool({ connectionString: this.config.databaseUrl });
    const publish = (runId: string, event: Omit<TraceEvent, 'ts' | 'runId'>) =>
      this.trace.publish(runId, event);

    if (this.config.queueDriver === 'bullmq') {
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
        publish,
        runTtlHours: this.config.runTtlHours,
        log: (obj) => this.logger.info(obj),
      });

      this.queueEventsHandler = createQueueEventsHandler({
        pool: this.pool,
        queue: this.queue,
        dlq: this.dlq,
        publish,
        redisUrl: this.config.redisUrl,
      });
    } else {
      this.sqs = createSqsClient(this.config.sqsEndpoint!, this.config.sqsRegion);
    }

    this.cleanupTimer = setInterval(() => {
      if (this.config.queueDriver === 'bullmq' && this.dlq) {
        void cleanupExpiredRuns(this.pool, this.dlq)
          .then((result) => {
            if (result.runs > 0 || result.dlqJobs > 0) {
              this.logger.info({ msg: 'cleanup done', ...result });
            }
          })
          .catch((err) => this.logger.error({ msg: 'cleanup failed', err: String(err) }));
      } else {
        void cleanupExpiredSqsRuns(this.pool)
          .then((result) => {
            if (result.runs > 0) {
              this.logger.info({ msg: 'cleanup done (sqs)', ...result });
            }
          })
          .catch((err) => this.logger.error({ msg: 'cleanup failed', err: String(err) }));
      }
    }, this.config.cleanupIntervalMs);
  }

  async onModuleInit() {
    if (this.config.queueDriver !== 'sqs' || !this.sqs) return;
    const { queueUrl, dlqUrl } = await ensureSqsQueues(this.sqs, {
      queueName: this.config.sqsQueueName,
      dlqName: this.config.sqsDlqName,
      visibilityTimeoutSeconds: this.config.sqsVisibilityTimeoutSeconds,
      maxReceiveCount: this.config.sqsMaxReceiveCount,
    });
    this.flow = createSqsOrderFlow({
      pool: this.pool,
      sqs: this.sqs,
      queueUrl,
      dlqUrl,
      publish: (runId, event) => this.trace.publish(runId, event),
      runTtlHours: this.config.runTtlHours,
      log: (obj) => this.logger.info(obj),
    });
  }

  async onApplicationShutdown() {
    clearInterval(this.cleanupTimer);
    if (this.queueEventsHandler) await this.queueEventsHandler.close();
    if (this.dlq) await this.dlq.close();
    if (this.queue) await this.queue.close();
    if (this.sqs) this.sqs.destroy();
    await this.pool.end();
  }

  private assertLiveEnabled() {
    if (!this.config.liveLabEnabled) {
      throw new HttpException('Live lab is disabled', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  async createRun() {
    this.assertLiveEnabled();
    try {
      return await this.flow.createRun({ maxActiveRuns: this.config.maxActiveRuns });
    } catch (err) {
      if (err instanceof LimitReachedError) {
        throw new HttpException(err.message, HttpStatus.TOO_MANY_REQUESTS);
      }
      throw err;
    }
  }

  async createOrder(runId: string, dto: CreateOrderDto) {
    this.assertLiveEnabled();
    try {
      return await this.flow.createOrder(runId, dto, {
        maxOrdersPerRun: this.config.maxOrdersPerRun,
      });
    } catch (err) {
      if (err instanceof LimitReachedError) {
        throw new HttpException(err.message, HttpStatus.TOO_MANY_REQUESTS);
      }
      throw err;
    }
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
