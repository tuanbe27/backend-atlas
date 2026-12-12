export interface AppConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  runTtlHours: number;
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
  };
}
