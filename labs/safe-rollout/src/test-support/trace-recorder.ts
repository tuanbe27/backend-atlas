import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { assertNoSyntheticToken, traceChannel, type TraceEvent } from '../shared/trace';

async function snapshot(pool: Pool, runId: string) {
  const { rows: [db] } = await pool.query(
    "SELECT " +
    "(SELECT COALESCE(jsonb_agg(f ORDER BY f.name),'[]') FROM flags f WHERE run_id=$1) AS flags, " +
    "(SELECT COALESCE(jsonb_agg(a ORDER BY a.id),'[]') FROM flag_audit a WHERE run_id=$1) AS flag_audit, " +
    "(SELECT COALESCE(jsonb_agg(t ORDER BY t.shop),'[]') FROM " +
    "   (SELECT shop,kind,status,token_version,access_expires_at,legacy_delete_after, " +
    "       legacy_token_enc IS NOT NULL AS has_legacy_token FROM shop_tokens WHERE run_id=$1) t) AS shop_tokens, " +
    "(SELECT COALESCE(jsonb_agg(a ORDER BY a.id),'[]') FROM migration_attempts a WHERE run_id=$1) AS migration_attempts, " +
    "(SELECT COALESCE(jsonb_agg(m),'[]') FROM run_metrics m WHERE run_id=$1) AS run_metrics",
    [runId],
  );
  return { db, metrics: db.run_metrics[0] ?? null };
}
export async function startRecorder(pool: Pool, runId: string, fixtureId: string, file: string, name: string) {
  const dir = process.env.TRACE_EXPORT_DIR;
  if (!dir) return undefined;
  if (!/^sr-[a-z0-9-]+$/.test(fixtureId) || !/^src\/[a-z-]+\.integration\.test\.ts$/.test(file)) {
    throw new Error('Invalid fixture metadata');
  }
  const subscriber = await pool.connect();
  const mark = JSON.stringify({ barrier: randomUUID() });
  const steps: Array<{event:TraceEvent} & Awaited<ReturnType<typeof snapshot>>> = [];
  let pending = Promise.resolve();
  let failed = false;
  let barrier: (() => void) | undefined;
  const onEvent = ({payload}: {payload?: string}) => {
    if (!payload) return;
    if (payload === mark) { barrier?.(); return; }
    const event = JSON.parse(payload) as TraceEvent;
    if (event.runId !== runId) return;
    pending = pending.then(async () => {
      if (failed) return;
      steps.push({ event, ...await snapshot(pool, runId) });
    }).catch(() => { failed = true; });
  };
  subscriber.on('notification', onEvent);
  await subscriber.query('LISTEN ' + traceChannel);
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    subscriber.off('notification', onEvent);
    try { await subscriber.query('UNLISTEN ' + traceChannel); subscriber.release(); }
    catch { subscriber.release(true); }
  }
  return {
    close,
    async finish(): Promise<string> {
      let timer: NodeJS.Timeout | undefined;
      try {
        const received = new Promise<void>((resolve, reject) => {
          barrier = resolve;
          timer = setTimeout(() => reject(new Error('Trace receipt barrier timed out')), 5000);
        });
        await Promise.all([received, pool.query('SELECT pg_notify($1,$2)', [traceChannel, mark])]);
        await pending;
        if (failed || !steps.length) throw new Error('Could not record ' + fixtureId);
        const gitSha = execFileSync('git', ['rev-parse','HEAD'], { encoding:'utf8' }).trim();
        const { GITHUB_ACTIONS, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
        const ciRunUrl = GITHUB_ACTIONS === 'true' && GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID
          ? GITHUB_SERVER_URL + '/' + GITHUB_REPOSITORY + '/actions/runs/' + GITHUB_RUN_ID : null;
        const text = JSON.stringify({
          schemaVersion: 1, fixtureId, lab: 'safe-rollout',
          test: { file: 'labs/safe-rollout/' + file, name },
          gitSha, ciRunUrl, runId, recordedAt: new Date().toISOString(),
          snapshotTiming: 'read-after-event-received', steps,
        }, null, 2) + '\n';
        assertNoSyntheticToken(text);
        if (/"[^"]*_enc"\s*:|"(?:client_secret|access_token|refresh_token)"\s*:/i.test(text)) {
          throw new Error('Disallowed fixture field');
        }
        await mkdir(dir, {recursive:true});
        const path = resolve(dir, fixtureId + '.json');
        await writeFile(path, text);
        return path;
      } finally {
        if (timer) clearTimeout(timer);
        await close();
      }
    },
  };
}
