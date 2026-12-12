import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { Db } from './db';
import { incrementMetric } from './metrics';
import { WebhookJobData, webhookJobId } from './queue';
import { TraceEvent } from './trace';

export const TERMINAL_PROCESS_STATUSES = [
  'processed',
  'skipped_no_change',
  'skipped_stale',
  'ignored_topic',
] as const;

export interface InboxRow {
  id: string;
  run_id: string;
  webhook_id: string;
  topic: string;
  shop_domain: string;
  triggered_at: Date | null;
  fail_mode: string | null;
  raw_payload: string;
  enqueue_status: string;
  process_status: string;
  attempts: number;
  last_error: string | null;
  received_at: Date;
  processed_at: Date | null;
}

export interface NewInboxEntry {
  runId: string;
  webhookId: string;
  topic: string;
  shopDomain: string;
  triggeredAt: Date | null;
  failMode: string | null;
  rawPayload: string;
}

// Durable inbox: the row exists before the API answers 200. The unique key turns
// concurrent deliveries of the same webhook into a single stored row.
export async function insertInbox(pool: Pool, entry: NewInboxEntry): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO webhook_inbox
       (run_id, webhook_id, topic, shop_domain, triggered_at, fail_mode, raw_payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (run_id, webhook_id) DO NOTHING
     RETURNING id`,
    [
      entry.runId,
      entry.webhookId,
      entry.topic,
      entry.shopDomain,
      entry.triggeredAt,
      entry.failMode,
      entry.rawPayload,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function selectInbox(
  db: Db,
  runId: string,
  webhookId: string,
): Promise<InboxRow | null> {
  const { rows } = await db.query('SELECT * FROM webhook_inbox WHERE run_id = $1 AND webhook_id = $2', [
    runId,
    webhookId,
  ]);
  return (rows[0] as InboxRow | undefined) ?? null;
}

export async function bumpAttempts(db: Db, runId: string, webhookId: string): Promise<number> {
  const { rows } = await db.query(
    `UPDATE webhook_inbox
     SET attempts = attempts + 1
     WHERE run_id = $1 AND webhook_id = $2
     RETURNING attempts`,
    [runId, webhookId],
  );
  return rows[0].attempts as number;
}

export async function setEnqueueStatus(
  db: Db,
  runId: string,
  webhookId: string,
  status: 'pending' | 'enqueued',
): Promise<void> {
  await db.query(
    'UPDATE webhook_inbox SET enqueue_status = $3 WHERE run_id = $1 AND webhook_id = $2',
    [runId, webhookId, status],
  );
}

export async function setProcessStatus(
  db: Db,
  runId: string,
  webhookId: string,
  status: string,
  lastError: string | null = null,
): Promise<void> {
  await db.query(
    `UPDATE webhook_inbox
     SET process_status = $3,
         last_error = $4,
         processed_at = CASE WHEN $3 = 'processed' THEN now() ELSE processed_at END
     WHERE run_id = $1 AND webhook_id = $2`,
    [runId, webhookId, status, lastError],
  );
}

export interface SweepDeps {
  pool: Pool;
  queue: Queue<WebhookJobData>;
  publish: (runId: string, event: Omit<TraceEvent, 'ts' | 'runId'>) => Promise<void>;
}

// Re-enqueues inbox rows whose first `queue.add` never landed (Redis down,
// simulated enqueue failure, API killed right after the insert).
// `minAgeMs` keeps background timer sweeps from racing an in-flight HTTP
// request that just inserted the inbox row and is still calling `queue.add`.
export async function sweepPendingEnqueues(
  deps: SweepDeps,
  runId?: string,
  minAgeMs = 0,
): Promise<{ replayed: number }> {
  const params: Array<string | number> = [];
  const clauses = [`enqueue_status = 'pending'`];
  if (runId) {
    params.push(runId);
    clauses.push(`run_id = $${params.length}`);
  }
  if (minAgeMs > 0) {
    params.push(minAgeMs);
    clauses.push(`received_at <= now() - ($${params.length}::bigint * interval '1 millisecond')`);
  }

  const { rows } = await deps.pool.query(
    `UPDATE webhook_inbox
     SET enqueue_status = 'enqueued'
     WHERE ${clauses.join(' AND ')}
     RETURNING run_id, webhook_id`,
    params,
  );

  let replayed = 0;
  for (const row of rows as { run_id: string; webhook_id: string }[]) {
    try {
      await deps.queue.add(
        'process-webhook',
        { runId: row.run_id, webhookId: row.webhook_id },
        { jobId: webhookJobId(row.run_id, row.webhook_id) },
      );
    } catch {
      // Leave it pending so the next sweep retries.
      await setEnqueueStatus(deps.pool, row.run_id, row.webhook_id, 'pending');
      continue;
    }

    replayed += 1;
    await incrementMetric(deps.pool, row.run_id, 'replayed_from_inbox');
    await deps.publish(row.run_id, {
      type: 'replayed_from_inbox',
      webhookId: row.webhook_id,
    });
  }

  return { replayed };
}
