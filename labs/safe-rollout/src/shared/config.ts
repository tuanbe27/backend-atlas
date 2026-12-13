function int(name: string, fallback: number, min = 0, max = 86_400_000) {
  const raw = process.env[name];
  const n = raw === undefined ? fallback : /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error('Invalid config: ' + name);
  return n;
}
function ratio() {
  const raw = process.env.ROLLBACK_FAIL_RATIO ?? '0.2';
  if (!/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(raw)) throw new Error('Invalid config: ROLLBACK_FAIL_RATIO');
  return Number(raw);
}
export function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('Missing config: ' + name);
  return value;
}
const labMode = process.env.LAB_MODE === 'true';
export const config = {
  labMode,
  labBug: labMode && process.env.LAB_BUG === 'verify-wrong-header' ? 'verify-wrong-header' : undefined,
  host: process.env.HOST ?? '127.0.0.1',
  apiPort: int('PORT', 3008, 0, 65535),
  providerPort: int('PROVIDER_PORT', 3108, 0, 65535),
  fakePort: int('FAKE_PORT', 3009, 0, 65535),
  runTtlMinutes: int('RUN_TTL_MINUTES', 30, 1, 1440),
  fakeMaxRuns: int('FAKE_MAX_RUNS', 64, 1, 256),
  fakePairLimit: int('FAKE_MAX_LIVE_PAIRS', 128, 2, 1000),
  flagCacheMs: int('FLAG_CACHE_MS', 2000),
  get providerHmacSecret() {
    const secret = required('PROVIDER_HMAC_SECRET');
    if (Buffer.byteLength(secret) < 32) throw new Error('Invalid config: PROVIDER_HMAC_SECRET');
    return secret;
  },
  hmacMaxSkewS: int('HMAC_MAX_SKEW_S', 300, 0, 86400),
  refreshSkewMs: int('REFRESH_SKEW_MS', 60_000),
  refreshLockTimeoutMs: int('REFRESH_LOCK_TIMEOUT_MS', 5000, 1),
  shopifyTimeoutMs: int('SHOPIFY_TIMEOUT_MS', 3000, 1),
  recoveryWindowMs: int('RECOVERY_WINDOW_MS', 60_000),
  accessTtlS: int('ACCESS_TTL_S', 120, 1, 86400),
  refreshTtlS: int('REFRESH_TTL_S', 900, 1),
  legacyRetainMs: int('LEGACY_RETAIN_MS', 30_000),
  rollbackMinFailures: int('ROLLBACK_MIN_FAILURES', 3, 1, 100),
  rollbackFailRatio: ratio(),
  poolMax: int('PG_POOL_MAX', 24, 4, 100),
};
export const isRunId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
export const isShop = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 78 && /^[a-z0-9-]+\.myshopify\.com$/.test(value);
