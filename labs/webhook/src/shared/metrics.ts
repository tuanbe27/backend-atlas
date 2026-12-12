import { Db } from './db';

export const METRIC_KEYS = [
  'received',
  'rejected_hmac',
  'duplicate_delivery',
  'skipped_stale',
  'skipped_no_change',
  'ignored_topic',
  'processed',
  'retried',
  'dlq',
  'replayed_from_inbox',
] as const;

export type MetricKey = (typeof METRIC_KEYS)[number];

export type RunMetrics = Record<MetricKey, number>;

function isMetricKey(key: string): key is MetricKey {
  return (METRIC_KEYS as readonly string[]).includes(key);
}

// Counters live in Postgres so the API and the worker (separate containers)
// both increment the same row in a transaction, with no Redis drift.
export async function incrementMetric(db: Db, runId: string, key: MetricKey): Promise<void> {
  if (!isMetricKey(key)) {
    throw new Error(`unknown metric: ${key}`);
  }
  await db.query(`UPDATE run_metrics SET ${key} = ${key} + 1 WHERE run_id = $1`, [runId]);
}

export async function ensureMetricsRow(db: Db, runId: string): Promise<void> {
  await db.query('INSERT INTO run_metrics (run_id) VALUES ($1) ON CONFLICT (run_id) DO NOTHING', [
    runId,
  ]);
}

export async function readMetrics(db: Db, runId: string): Promise<RunMetrics | null> {
  const { rows } = await db.query(`SELECT ${METRIC_KEYS.join(', ')} FROM run_metrics WHERE run_id = $1`, [
    runId,
  ]);
  if (rows.length === 0) return null;
  return rows[0] as RunMetrics;
}
