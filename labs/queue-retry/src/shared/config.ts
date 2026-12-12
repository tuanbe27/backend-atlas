export type QueueDriver = 'bullmq' | 'sqs';

export interface AppConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  queueDriver: QueueDriver;
  sqsEndpoint?: string;
  sqsRegion: string;
  sqsQueueName: string;
  sqsDlqName: string;
  sqsVisibilityTimeoutSeconds: number;
  sqsMaxReceiveCount: number;
  runTtlHours: number;
  liveLabEnabled: boolean;
  maxOrdersPerRun: number;
  maxActiveRuns: number;
  cleanupIntervalMs: number;
  sseMaxTotal: number;
  sseMaxPerIp: number;
  sseIdleTimeoutMs: number;
}

export function getConfig(): AppConfig {
  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }
  if (!redisUrl) {
    throw new Error('REDIS_URL is required');
  }

  const queueDriver = (process.env.QUEUE_DRIVER ?? 'bullmq') as QueueDriver;
  if (queueDriver !== 'bullmq' && queueDriver !== 'sqs') {
    throw new Error(`Unsupported QUEUE_DRIVER: ${queueDriver}`);
  }
  const sqsEndpoint = process.env.SQS_ENDPOINT;
  if (queueDriver === 'sqs' && !sqsEndpoint) {
    throw new Error('SQS_ENDPOINT is required when QUEUE_DRIVER=sqs');
  }

  return {
    port: Number(process.env.PORT ?? 3001),
    databaseUrl,
    redisUrl,
    queueDriver,
    sqsEndpoint,
    sqsRegion: process.env.SQS_REGION ?? 'elasticmq',
    sqsQueueName: process.env.SQS_QUEUE_NAME ?? 'orders',
    sqsDlqName: process.env.SQS_DLQ_NAME ?? 'orders-dlq',
    sqsVisibilityTimeoutSeconds: Number(process.env.SQS_VISIBILITY_TIMEOUT_SECONDS ?? 5),
    sqsMaxReceiveCount: Number(process.env.SQS_MAX_RECEIVE_COUNT ?? 3),
    runTtlHours: Number(process.env.RUN_TTL_HOURS ?? 1),
    liveLabEnabled: process.env.LIVE_LAB_ENABLED !== 'false',
    maxOrdersPerRun: Number(process.env.MAX_ORDERS_PER_RUN ?? 20),
    maxActiveRuns: Number(process.env.MAX_ACTIVE_RUNS ?? 10),
    cleanupIntervalMs: Number(process.env.CLEANUP_INTERVAL_MS ?? 10 * 60 * 1000),
    sseMaxTotal: Number(process.env.SSE_MAX_TOTAL ?? 50),
    sseMaxPerIp: Number(process.env.SSE_MAX_PER_IP ?? 3),
    sseIdleTimeoutMs: Number(process.env.SSE_IDLE_TIMEOUT_MS ?? 10 * 60 * 1000),
  };
}
