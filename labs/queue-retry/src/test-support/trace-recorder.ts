import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import type { Pool } from 'pg';
import type { TraceEvent } from '../shared/trace';

const repoRoot = resolve(__dirname, '../../../..');

async function readSnapshot(pool: Pool, runId: string) {
  const { rows: orders } = await pool.query(
    'SELECT run_id, order_id, status, attempts, last_error, updated_at FROM orders WHERE run_id = $1 ORDER BY order_id',
    [runId],
  );
  const { rows: effects } = await pool.query(
    'SELECT id, run_id, order_id, job_id, created_at FROM order_effects WHERE run_id = $1 ORDER BY id',
    [runId],
  );
  return { db: { orders, order_effects: effects }, metrics: null };
}

export function createTraceRecorder(options: {
  pool: Pool;
  runId: string;
  fixtureId: string;
  testFile: string;
  testName: string;
}) {
  const dir = process.env.TRACE_EXPORT_DIR;
  if (!dir) return undefined;

  const { pool, runId, fixtureId, testFile, testName } = options;
  if (!/^[a-z0-9-]+$/.test(fixtureId)) {
    throw new Error(`Invalid trace fixture ID: ${fixtureId}`);
  }

  const steps: Array<{ event: TraceEvent } & Awaited<ReturnType<typeof readSnapshot>>> = [];
  let pending = Promise.resolve();
  let failure: Error | undefined;

  return {
    record(event: TraceEvent) {
      // Do not await DB I/O in the Redis handler or change its arrival order.
      pending = pending.then(async () => {
        if (failure) return;
        if (event.runId !== runId) throw new Error('Unexpected run ID in trace');
        steps.push({ event, ...(await readSnapshot(pool, runId)) });
      }).catch((cause: unknown) => {
        failure = new Error(`Could not capture trace fixture ${fixtureId}`, { cause });
      });
    },

    async write() {
      await pending;
      if (failure) throw failure;
      if (steps.length === 0) throw new Error(`No events received for trace fixture ${fixtureId}`);

      const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: repoRoot,
        encoding: 'utf8',
      }).trim();
      const { GITHUB_ACTIONS, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
      const ciRunUrl = GITHUB_ACTIONS === 'true' && GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID
        ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`
        : null;
      const json = JSON.stringify({
        schemaVersion: 1,
        fixtureId,
        lab: 'queue-retry',
        test: { file: relative(repoRoot, testFile).split(sep).join('/'), name: testName },
        gitSha,
        ciRunUrl,
        recordedAt: new Date().toISOString(),
        runId,
        snapshotTiming: 'read-after-event-received',
        steps,
      }, null, 2) + '\n';

      // Reject suspect data rather than altering an observed event or row.
      if (/secret|x-shopify-hmac|authorization/i.test(json)) {
        throw new Error(`Trace fixture ${fixtureId} contains a prohibited field or value`);
      }
      await mkdir(dir, { recursive: true });
      await writeFile(resolve(dir, `${fixtureId}.json`), json, 'utf8');
    },
  };
}
