import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from './config';
import { pool, type Executor } from './db';
import { bump } from './metrics';
import { emit } from './trace';

interface Flag {
  percent: number;
  killed: boolean;
}

interface Change extends Flag {
  actor: 'operator' | 'auto-rollback';
  reason: string;
}

export function bucketFor(name: string, shop: string): number {
  return createHash('sha256').update(`${name}:${shop}`).digest().readUInt32BE(0) % 10_000;
}

// Migration always calls this directly, bypassing the evaluator's local cache.
export async function readFlag(runId: string, name: string, client: Executor = pool): Promise<Flag> {
  const { rows } = await client.query<Flag>(
    'SELECT percent, killed FROM flags WHERE run_id = $1 AND name = $2',
    [runId, name],
  );
  return rows[0] ?? { percent: 0, killed: false };
}

// The caller owns the transaction, including any rollback bookkeeping.
export async function writeFlag(runId: string, name: string, change: Change, client: PoolClient) {
  const { percent, killed, actor, reason } = change;
  // Establish a row even for concurrent first writes, then serialize its audit history.
  await client.query(
    `INSERT INTO flags (run_id, name, percent, killed, updated_by)
     VALUES ($1, $2, 0, false, $3) ON CONFLICT (run_id, name) DO NOTHING`,
    [runId, name, actor],
  );
  const { rows: [before] } = await client.query<Flag>(
    'SELECT percent, killed FROM flags WHERE run_id = $1 AND name = $2 FOR UPDATE',
    [runId, name],
  );
  await client.query(
    `UPDATE flags SET percent = $3, killed = $4, updated_by = $5, updated_at = clock_timestamp()
     WHERE run_id = $1 AND name = $2`,
    [runId, name, percent, killed, actor],
  );
  await client.query(
    `INSERT INTO flag_audit (run_id, name, old_percent, new_percent, killed, actor, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [runId, name, before.percent, percent, killed, actor, reason],
  );
  await emit(runId, 'flag_changed', { name, oldPercent: before.percent, percent, killed, actor }, client);
}

const cache = new Map<string, { flag: Flag; expires: number }>();
const cacheKey = (runId: string, name: string) => `${runId}:${name}`;

export function invalidateFlag(runId: string, name: string) {
  cache.delete(cacheKey(runId, name));
}

export async function evaluateFlag(runId: string, name: string, shop: string) {
  const key = cacheKey(runId, name);
  // Measure age from before the read: a slow DB response must not extend the kill window.
  const start = performance.now();
  let cached = cache.get(key);
  if (!cached || cached.expires <= start) {
    const flag = await readFlag(runId, name);
    cached = { flag, expires: start + config.flagCacheMs };
    if (cache.size >= 1024) cache.delete(cache.keys().next().value!);
    cache.set(key, cached);
  }
  const { percent, killed } = cached.flag;
  const bucket = bucketFor(name, shop);
  const on = !killed && bucket < percent * 100;
  await bump(runId, on ? 'flag_on' : 'flag_off');
  await emit(runId, 'flag_evaluated', { name, shop, percent, killed, bucket, on });
  return { on, bucket };
}
