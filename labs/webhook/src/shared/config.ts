export interface AppConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  webhookSecretCurrent: string;
  webhookSecretPrevious?: string;
  queueName: string;
  dlqName: string;
  retryAttempts: number;
  retryBackoffMs: number;
  sweepIntervalMs: number;
  runTtlMinutes: number;
}

export function getConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const databaseUrl = overrides.databaseUrl ?? process.env.DATABASE_URL;
  const redisUrl = overrides.redisUrl ?? process.env.REDIS_URL;
  const webhookSecretCurrent = overrides.webhookSecretCurrent ?? process.env.WEBHOOK_SECRET_CURRENT;

  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }
  if (!redisUrl) {
    throw new Error('REDIS_URL is required');
  }
  if (!webhookSecretCurrent) {
    throw new Error('WEBHOOK_SECRET_CURRENT is required');
  }

  const config: AppConfig = {
    port: Number(process.env.PORT ?? 3002),
    databaseUrl,
    redisUrl,
    webhookSecretCurrent,
    webhookSecretPrevious: overrides.webhookSecretPrevious ?? process.env.WEBHOOK_SECRET_PREVIOUS ?? '',
    queueName: process.env.WEBHOOK_QUEUE_NAME ?? 'webhooks',
    dlqName: process.env.WEBHOOK_DLQ_NAME ?? 'webhooks-dlq',
    retryAttempts: Number(process.env.RETRY_ATTEMPTS ?? 3),
    retryBackoffMs: Number(process.env.RETRY_BACKOFF_MS ?? 300),
    sweepIntervalMs: Number(process.env.SWEEP_INTERVAL_MS ?? 2000),
    runTtlMinutes: Number(process.env.RUN_TTL_MINUTES ?? 30),
  };

  return { ...config, ...overrides };
}
