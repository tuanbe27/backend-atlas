import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import type { Pool } from 'pg';
import type { TraceEvent } from '../shared/trace';

const repoRoot = resolve(__dirname, '../../../..');

async function readSnapshot(pool: Pool, runId: string) {
  // Allowlist columns: raw_payload and request headers are not part of the fixture.
  const { rows: inbox } = await pool.query(
    `SELECT id, run_id, webhook_id, topic, shop_domain, triggered_at, fail_mode,
            enqueue_status, process_status, attempts, last_error, received_at, processed_at
       FROM webhook_inbox WHERE run_id = $1 ORDER BY id`,
    [runId],
  );
  const { rows: orders } = await pool.query(
    `SELECT run_id, order_id, shop_domain, customer_email, financial_status, fulfillment_status,
            total_price, shipping_city, support_note, projected_hash, source_updated_at, updated_at
       FROM customer_support_orders WHERE run_id = $1 ORDER BY order_id`,
    [runId],
  );
  const { rows: effects } = await pool.query(
    `SELECT id, run_id, order_id, webhook_id, projected_hash, created_at
       FROM support_effects WHERE run_id = $1 ORDER BY id`,
    [runId],
  );
  const { rows: metrics } = await pool.query(
    `SELECT run_id, received, rejected_hmac, duplicate_delivery, skipped_stale, skipped_no_change,
            ignored_topic, processed, retried, dlq, replayed_from_inbox
       FROM run_metrics WHERE run_id = $1`,
    [runId],
  );
  return {
    db: { webhook_inbox: inbox, customer_support_orders: orders, support_effects: effects },
    metrics: metrics[0] ?? null,
  };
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
        lab: 'webhook',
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
