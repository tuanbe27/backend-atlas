import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { AppConfig, getConfig } from './config';
import { WebhookJobData, redisConnection, webhookJobOptions } from './queue';
import { publishTraceEvent, TraceEvent } from './trace';

export interface RuntimeOptions {
  config?: Partial<AppConfig>;
  /** Shared pool (tests reuse one pool across several API instances). */
  pool?: Pool;
}

export interface WebhookRuntime {
  config: AppConfig;
  pool: Pool;
  redis: Redis;
  queue: Queue<WebhookJobData>;
  dlq: Queue<WebhookJobData>;
  publish(runId: string, event: Omit<TraceEvent, 'ts' | 'runId'>): Promise<void>;
  close(): Promise<void>;
}

export function createRuntime(options: RuntimeOptions = {}): WebhookRuntime {
  const config = getConfig(options.config);
  const ownsPool = !options.pool;
  const pool = options.pool ?? new Pool({ connectionString: config.databaseUrl });
  const connection = redisConnection(config.redisUrl);
  const redis = new Redis(config.redisUrl);
  const queue = new Queue<WebhookJobData>(config.queueName, {
    connection,
    defaultJobOptions: webhookJobOptions(config.retryAttempts, config.retryBackoffMs),
  });
  const dlq = new Queue<WebhookJobData>(config.dlqName, { connection });

  return {
    config,
    pool,
    redis,
    queue,
    dlq,
    publish: (runId, event) => publishTraceEvent(redis, runId, event),
    async close() {
      await queue.close();
      await dlq.close();
      redis.disconnect();
      if (ownsPool) await pool.end();
    },
  };
}
