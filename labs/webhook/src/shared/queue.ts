export interface WebhookJobData {
  runId: string;
  webhookId: string;
}

export interface RedisConnectionOptions {
  host: string;
  port: number;
}

export function redisConnection(redisUrl: string): RedisConnectionOptions {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
  };
}

export function webhookJobId(runId: string, webhookId: string): string {
  return `${runId}__${webhookId}`;
}

// BullMQ only allows ':' in ids made of exactly three segments.
export function dlqJobId(runId: string, webhookId: string): string {
  return `dlq:${webhookJobId(runId, webhookId)}:dead`;
}

export function webhookJobOptions(retryAttempts: number, retryBackoffMs: number) {
  return {
    attempts: retryAttempts,
    backoff: { type: 'exponential' as const, delay: retryBackoffMs },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 100 },
  };
}
