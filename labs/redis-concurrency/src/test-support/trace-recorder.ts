import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import type { TraceEvent } from '../shared/trace';

const repoRoot = resolve(__dirname, '../../../..');
const limit = 512;

export async function scanKeys(redis: Redis, match: string): Promise<string[]> {
  const keys = new Set<string>();
  let cursor = '0';
  do {
    const [next, batch] = await redis.scan(cursor, 'MATCH', match, 'COUNT', 200);
    for (const key of batch) keys.add(key);
    cursor = next;
  } while (cursor !== '0');
  return [...keys].sort();
}

async function readSnapshot(pool: Pool, redis: Redis, runId: string) {
  const { rows: [db] } = await pool.query(
    `SELECT
       (SELECT COALESCE(jsonb_agg(o ORDER BY o.id), '[]'::jsonb) FROM shop_orders o WHERE run_id = $1) AS shop_orders,
       (SELECT COALESCE(jsonb_agg(s ORDER BY s.shop), '[]'::jsonb) FROM shop_sync_state s WHERE run_id = $1) AS shop_sync_state,
       (SELECT COALESCE(jsonb_agg(r ORDER BY r.id), '[]'::jsonb) FROM sync_runs r WHERE run_id = $1) AS sync_runs,
       (SELECT COALESCE(jsonb_agg(m), '[]'::jsonb) FROM run_metrics m WHERE run_id = $1) AS run_metrics`,
    [runId],
  );
  const keys = await scanKeys(redis, `rc:{${runId}}:*`);
  const redisState: Array<{ key: string; type: string; pttl: number; value: unknown }> = [];
  for (const key of keys) {
    const result = await redis.multi().type(key).pttl(key).exec();
    if (!result) throw new Error('Redis snapshot transaction aborted');
    for (const [err] of result) {
      if (err) throw err;
    }
    const type = String(result[0][1] ?? '');
    const pttl = Number(result[1][1]);
    if (type === 'none' || pttl === -2) continue;
    if (pttl < 0) throw new Error(`Redis key without TTL: ${key}`);
    // Sample values without decoding Redis's binary DUMP encoding; the test does
    // not rely on these reads, and a key can expire between the two samples.
    let data: unknown;
    try {
      data = type === 'string' ? await redis.get(key)
        : type === 'hash' ? await redis.hgetall(key) : null;
    } catch (cause) { throw new Error('Could not read Redis fixture value', { cause }); }
    const encoded = typeof data === 'string' ? data : JSON.stringify(data);
    const value = encoded.length > limit ? `${encoded.slice(0, limit)}…` : data;
    redisState.push({ key, type, pttl, value });
  }
  return { db, metrics: db?.run_metrics[0] ?? null, redis: redisState };
}

export function createTraceRecorder(options: { pool: Pool; redis: Redis; runId: string;
  fixtureId: string; testFile: string; testName: string }) {
  const dir = process.env.TRACE_EXPORT_DIR;
  if (!dir) return undefined;
  const { pool, redis, runId, fixtureId, testFile, testName } = options;
  if (!/^[a-z0-9-]+$/.test(fixtureId)) throw new Error('Invalid fixture ID');
  const steps: Array<{ event: TraceEvent } & Awaited<ReturnType<typeof readSnapshot>>> = [];
  let pending = Promise.resolve();
  let failure: unknown;
  return {
    record(event: TraceEvent) {
      pending = pending.then(async () => {
        if (failure) return;
        if (event.runId !== runId) throw new Error('Unexpected run ID in fixture');
        steps.push({ event, ...(await readSnapshot(pool, redis, runId)) });
      }).catch((error: unknown) => { failure = error; });
    },
    async write() {
      await pending;
      if (failure) throw new Error(`Could not capture ${fixtureId}`, { cause: failure });
      if (steps.length === 0) throw new Error(`No events received for ${fixtureId}`);
      const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
      const { GITHUB_ACTIONS, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
      const ciRunUrl = GITHUB_ACTIONS === 'true' && GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID
        ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` : null;
      const json = JSON.stringify({
        schemaVersion: 1, fixtureId, lab: 'redis-concurrency',
        test: { file: relative(repoRoot, testFile).split(sep).join('/'), name: testName },
        gitSha, ciRunUrl, recordedAt: new Date().toISOString(), runId,
        snapshotTiming: 'read-after-event-received', steps,
      }, null, 2) + '\n';
      if (/secret|authorization|x-shopify-hmac/i.test(json)) throw new Error('Unexpected fixture data');
      await mkdir(dir, { recursive: true });
      await writeFile(resolve(dir, `${fixtureId}.json`), json, 'utf8');
    },
  };
}
