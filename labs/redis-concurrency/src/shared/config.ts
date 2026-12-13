const settings = {
  port: ['PORT', 3003, 0, 65535],
  runTtlMs: ['RUN_TTL_MINUTES', 30, 0.001, 1440],
  slowQueryMs: ['SLOW_QUERY_MS', 300, 0, 30_000],
  cacheTtlMs: ['CACHE_TTL_MS', 30_000, 1, 3_600_000],
  rebuildLockMs: ['REBUILD_LOCK_MS', 1000, 1, 60_000],
  rebuildWaitMs: ['REBUILD_WAIT_MS', 2000, 1, 60_000],
  syncLockMs: ['SYNC_LOCK_MS', 1000, 1, 60_000],
  syncWorkMs: ['SYNC_WORK_MS', 100, 0, 30_000],
  bucketCapacity: ['BUCKET_CAPACITY', 40, 1, 1_000_000],
  bucketRefillPerSec: ['BUCKET_REFILL_PER_SEC', 2, 0.001, 1_000_000],
} as const;

type NumericSettings = Record<keyof typeof settings, number>;

export type Config = NumericSettings & {
  databaseUrl: string;
  redisUrl: string;
  labMode: boolean;
};

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const numeric = {} as NumericSettings;
  for (const key of Object.keys(settings) as Array<keyof NumericSettings>) {
    const [name, fallback, min, max] = settings[key];
    const value = env[name] === undefined ? fallback : Number(env[name]);
    const fractional = key === 'bucketRefillPerSec' || key === 'runTtlMs';
    if (!Number.isFinite(value) || value < min || value > max || (!fractional && !Number.isInteger(value))) {
      throw new Error(`Invalid ${name}`);
    }
    numeric[key] = key === 'runTtlMs' ? Math.ceil(value * 60_000) : value;
  }
  return {
    ...numeric,
    databaseUrl: env.DATABASE_URL ?? 'postgres://atlas:atlas@127.0.0.1:5434/atlas_redis',
    redisUrl: env.REDIS_URL ?? 'redis://127.0.0.1:6381',
    labMode: env.LAB_MODE === 'true',
  };
}

export function testEnvironment(overrides: Partial<NumericSettings & Pick<Config, 'labMode'>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PORT: '0', LAB_MODE: String(overrides.labMode ?? true), LOG_LEVEL: 'silent' };
  for (const key of Object.keys(settings) as Array<keyof NumericSettings>) {
    const [name, fallback] = settings[key];
    const value = overrides[key];
    env[name] = key === 'port' ? '0' : String(value === undefined ? fallback : key === 'runTtlMs' ? value / 60_000 : value);
  }
  return env;
}
