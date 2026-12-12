export interface AppConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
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

  return {
    port: Number(process.env.PORT ?? 3001),
    databaseUrl,
    redisUrl,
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
