import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { WebhookError } from './errors';
import { HmacMatch, verifyShopifyHmac } from './hmac';
import {
  insertInbox,
  setEnqueueStatus,
  setProcessStatus,
  sweepPendingEnqueues,
} from './inbox';
import { incrementMetric, readMetrics, RunMetrics } from './metrics';
import { WebhookJobData, dlqJobId, webhookJobId } from './queue';
import { WebhookRuntime } from './runtime';

export interface ReceiveWebhookInput {
  runId: string;
  rawBody: Buffer;
  hmacSignature?: string;
  webhookId?: string;
  topic?: string;
  shopDomain?: string;
  triggeredAt?: string;
  failMode?: string;
}

export type ReceiveWebhookResult =
  | { status: 'duplicate'; webhookId: string }
  | { status: 'accepted'; webhookId: string; enqueued: boolean };

function parseTimestamp(value?: string): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function requireHeader(value: string | undefined, header: string): string {
  if (!value || value.length === 0) {
    throw new WebhookError(400, `${header} header is required`);
  }
  return value;
}

export async function createRun(runtime: WebhookRuntime): Promise<{ runId: string; expiresAt: string }> {
  const runId = randomUUID();
  const expiresAt = new Date(Date.now() + runtime.config.runTtlMinutes * 60_000);

  const client = await runtime.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO runs (run_id, expires_at) VALUES ($1, $2)', [runId, expiresAt]);
    await client.query('INSERT INTO run_metrics (run_id) VALUES ($1)', [runId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  return { runId, expiresAt: expiresAt.toISOString() };
}

export async function receiveWebhook(
  runtime: WebhookRuntime,
  input: ReceiveWebhookInput,
): Promise<ReceiveWebhookResult> {
  const webhookId = requireHeader(input.webhookId, 'X-Shopify-Webhook-Id');
  const topic = requireHeader(input.topic, 'X-Shopify-Topic');
  const shopDomain = input.shopDomain && input.shopDomain.length > 0
    ? input.shopDomain
    : 'demo.myshopify.com';

  const run = await runtime.pool.query('SELECT 1 FROM runs WHERE run_id = $1', [input.runId]);
  if (run.rowCount === 0) {
    throw new WebhookError(404, 'run not found');
  }

  await incrementMetric(runtime.pool, input.runId, 'received');

  const matched: HmacMatch = verifyShopifyHmac(
    input.rawBody,
    input.hmacSignature,
    runtime.config.webhookSecretCurrent,
    runtime.config.webhookSecretPrevious,
  );
  if (!matched) {
    await incrementMetric(runtime.pool, input.runId, 'rejected_hmac');
    throw new WebhookError(401, 'invalid HMAC signature');
  }

  let inserted: boolean;
  try {
    inserted = await insertInbox(runtime.pool, {
      runId: input.runId,
      webhookId,
      topic,
      shopDomain,
      triggeredAt: parseTimestamp(input.triggeredAt),
      failMode: input.failMode && input.failMode.length > 0 ? input.failMode : null,
      rawPayload: input.rawBody.toString('utf8'),
    });
  } catch (err) {
    // Never answer 200 when the webhook was not persisted durably.
    throw new WebhookError(503, `webhook inbox write failed: ${String(err)}`);
  }

  if (!inserted) {
    await incrementMetric(runtime.pool, input.runId, 'duplicate_delivery');
    await runtime.publish(input.runId, { type: 'duplicate_delivery', webhookId, topic });
    return { status: 'duplicate', webhookId };
  }

  await runtime.publish(input.runId, { type: 'received', webhookId, topic });

  if (input.failMode === 'enqueue-error') {
    await runtime.publish(input.runId, {
      type: 'enqueue_failed',
      webhookId,
      topic,
      error: 'simulated enqueue failure',
    });
    return { status: 'accepted', webhookId, enqueued: false };
  }

  try {
    await runtime.queue.add(
      'process-webhook',
      { runId: input.runId, webhookId },
      { jobId: webhookJobId(input.runId, webhookId) },
    );
  } catch (err) {
    // The inbox row is durable and still `pending`; the sweeper will replay it.
    await runtime.publish(input.runId, {
      type: 'enqueue_failed',
      webhookId,
      topic,
      error: String(err),
    });
    return { status: 'accepted', webhookId, enqueued: false };
  }

  await setEnqueueStatus(runtime.pool, input.runId, webhookId, 'enqueued');
  await runtime.publish(input.runId, { type: 'enqueued', webhookId, topic });

  return { status: 'accepted', webhookId, enqueued: true };
}

export async function sweep(
  runtime: WebhookRuntime,
  runId?: string,
  minAgeMs = 0,
): Promise<{ replayed: number }> {
  return sweepPendingEnqueues(
    { pool: runtime.pool, queue: runtime.queue, publish: runtime.publish },
    runId,
    minAgeMs,
  );
}

async function removeJob(queue: Queue<WebhookJobData>, jobId: string): Promise<void> {
  const job = await queue.getJob(jobId);
  if (!job) return;
  try {
    await job.remove();
  } catch {
    // An active job cannot be removed; leaving it in place is the safest choice.
  }
}

export async function replayDlq(
  runtime: WebhookRuntime,
  runId: string,
  webhookId: string,
  clearFailMode = true,
): Promise<{ status: 'replayed'; webhookId: string }> {
  const { rows } = await runtime.pool.query(
    'SELECT process_status FROM webhook_inbox WHERE run_id = $1 AND webhook_id = $2',
    [runId, webhookId],
  );
  const row = rows[0] as { process_status: string } | undefined;
  if (!row) throw new WebhookError(404, 'webhook not found');
  if (row.process_status !== 'dlq') throw new WebhookError(409, 'webhook is not in the DLQ');

  const jobId = webhookJobId(runId, webhookId);
  await removeJob(runtime.queue, jobId);
  await removeJob(runtime.dlq, dlqJobId(runId, webhookId));

  await runtime.pool.query(
    `UPDATE webhook_inbox
     SET process_status = 'pending',
         attempts = 0,
         last_error = NULL,
         fail_mode = CASE WHEN $3 THEN NULL ELSE fail_mode END
     WHERE run_id = $1 AND webhook_id = $2`,
    [runId, webhookId, clearFailMode],
  );

  try {
    await runtime.queue.add('process-webhook', { runId, webhookId }, { jobId });
  } catch (err) {
    await setProcessStatus(runtime.pool, runId, webhookId, 'dlq');
    throw new WebhookError(503, `replay enqueue failed: ${String(err)}`);
  }

  await runtime.publish(runId, { type: 'dlq_replayed', webhookId });
  return { status: 'replayed', webhookId };
}

export interface OrderSnapshot {
  orderId: string;
  shopDomain: string;
  customerEmail: string | null;
  financialStatus: string | null;
  fulfillmentStatus: string | null;
  totalPrice: string | null;
  shippingCity: string | null;
  supportNote: string | null;
  projectedHash: string;
  sourceUpdatedAt: string;
  updatedAt: string;
  effectsCount: number;
}

export async function getOrderSnapshot(
  runtime: WebhookRuntime,
  runId: string,
  orderId: string,
): Promise<OrderSnapshot> {
  const { rows } = await runtime.pool.query(
    'SELECT * FROM customer_support_orders WHERE run_id = $1 AND order_id = $2',
    [runId, orderId],
  );
  const row = rows[0];
  if (!row) throw new WebhookError(404, 'order not found');

  const { rows: effectRows } = await runtime.pool.query(
    'SELECT COUNT(*)::int AS n FROM support_effects WHERE run_id = $1 AND order_id = $2',
    [runId, orderId],
  );

  return {
    orderId: row.order_id,
    shopDomain: row.shop_domain,
    customerEmail: row.customer_email,
    financialStatus: row.financial_status,
    fulfillmentStatus: row.fulfillment_status,
    totalPrice: row.total_price,
    shippingCity: row.shipping_city,
    supportNote: row.support_note,
    projectedHash: row.projected_hash,
    sourceUpdatedAt: (row.source_updated_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
    effectsCount: effectRows[0].n as number,
  };
}

export async function getMetrics(
  runtime: WebhookRuntime,
  runId: string,
): Promise<RunMetrics> {
  const metrics = await readMetrics(runtime.pool, runId);
  if (!metrics) throw new WebhookError(404, 'run not found');
  return metrics;
}
