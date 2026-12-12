import { Job } from 'bullmq';
import pino from 'pino';
import {
  TERMINAL_PROCESS_STATUSES,
  bumpAttempts,
  selectInbox,
  setProcessStatus,
} from '../shared/inbox';
import { incrementMetric } from '../shared/metrics';
import { hashProjection, projectOrder, ShopifyOrderPayload } from '../shared/projection';
import { dlqJobId, WebhookJobData } from '../shared/queue';
import { WebhookRuntime } from '../shared/runtime';

const HANDLED_TOPICS = new Set(['orders/create', 'orders/updated']);

type Outcome = 'processed' | 'skipped_no_change' | 'skipped_stale';

export async function processWebhookJob(
  runtime: WebhookRuntime,
  job: Job<WebhookJobData>,
  logger: pino.Logger,
): Promise<void> {
  const startedAt = Date.now();
  const { runId, webhookId } = job.data;

  const row = await selectInbox(runtime.pool, runId, webhookId);
  if (!row) {
    logger.error({ msg: 'webhook row missing', runId, webhookId, jobId: job.id });
    return;
  }

  // At-least-once delivery: a retried or duplicated job must be a no-op.
  if ((TERMINAL_PROCESS_STATUSES as readonly string[]).includes(row.process_status)) {
    logger.info({
      msg: 'webhook already settled, skipping',
      runId,
      webhookId,
      jobId: job.id,
      processStatus: row.process_status,
    });
    return;
  }

  const attempt = await bumpAttempts(runtime.pool, runId, webhookId);
  logger.info({
    msg: 'webhook processing',
    type: 'processing',
    runId,
    webhookId,
    topic: row.topic,
    jobId: job.id,
    attempt,
    failMode: row.fail_mode,
  });
  await runtime.publish(runId, {
    type: 'processing',
    webhookId,
    topic: row.topic,
    jobId: job.id,
    attempt,
  });

  if (row.fail_mode === 'transient-1' && attempt === 1) {
    const error = 'simulated transient failure (first attempt)';
    await incrementMetric(runtime.pool, runId, 'retried');
    await setProcessStatus(runtime.pool, runId, webhookId, 'pending', error);
    await runtime.publish(runId, { type: 'retried', webhookId, topic: row.topic, attempt, error });
    throw new Error(error);
  }

  if (row.fail_mode === 'permanent') {
    const error = 'simulated permanent failure';
    if (attempt >= runtime.config.retryAttempts) {
      await runtime.dlq.add(
        'dead-letter',
        { runId, webhookId },
        { jobId: dlqJobId(runId, webhookId) },
      );
      await setProcessStatus(runtime.pool, runId, webhookId, 'dlq', error);
      await incrementMetric(runtime.pool, runId, 'dlq');
      await runtime.publish(runId, { type: 'dlq', webhookId, topic: row.topic, attempt, error });
      logger.warn({ msg: 'webhook dead-lettered', runId, webhookId, jobId: job.id, attempt, error });
      return;
    }

    await incrementMetric(runtime.pool, runId, 'retried');
    await setProcessStatus(runtime.pool, runId, webhookId, 'pending', error);
    await runtime.publish(runId, { type: 'retried', webhookId, topic: row.topic, attempt, error });
    throw new Error(error);
  }

  if (!HANDLED_TOPICS.has(row.topic)) {
    await setProcessStatus(runtime.pool, runId, webhookId, 'ignored_topic');
    await incrementMetric(runtime.pool, runId, 'ignored_topic');
    await runtime.publish(runId, { type: 'ignored_topic', webhookId, topic: row.topic, attempt });
    return;
  }

  const payload = JSON.parse(row.raw_payload) as ShopifyOrderPayload;
  const orderId = String(payload.id);
  const incomingUpdatedAt = new Date(payload.updated_at ?? '');
  if (Number.isNaN(incomingUpdatedAt.getTime())) {
    throw new Error('invalid updated_at in payload');
  }

  const projection = projectOrder(payload);
  const projectedHash = hashProjection(projection);
  const shopDomain = payload.shop_domain ?? row.shop_domain;

  const client = await runtime.pool.connect();
  let outcome: Outcome | undefined;
  try {
    await client.query('BEGIN');
    // Serialize per order so concurrent workers cannot interleave the guard.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${runId}__${orderId}`]);

    const { rows } = await client.query(
      `SELECT projected_hash, source_updated_at
       FROM customer_support_orders
       WHERE run_id = $1 AND order_id = $2`,
      [runId, orderId],
    );
    const stored = rows[0] as { projected_hash: string; source_updated_at: Date } | undefined;

    if (stored && incomingUpdatedAt.getTime() < new Date(stored.source_updated_at).getTime()) {
      outcome = 'skipped_stale';
      await client.query(
        `UPDATE webhook_inbox SET process_status = 'skipped_stale', processed_at = now()
         WHERE run_id = $1 AND webhook_id = $2`,
        [runId, webhookId],
      );
      await incrementMetric(client, runId, 'skipped_stale');
    } else if (stored && stored.projected_hash === projectedHash) {
      outcome = 'skipped_no_change';
      // Same customer-support view: only advance the watermark, write no effect.
      await client.query(
        `UPDATE customer_support_orders
         SET source_updated_at = GREATEST(source_updated_at, $3), updated_at = now()
         WHERE run_id = $1 AND order_id = $2`,
        [runId, orderId, incomingUpdatedAt],
      );
      await client.query(
        `UPDATE webhook_inbox SET process_status = 'skipped_no_change', processed_at = now()
         WHERE run_id = $1 AND webhook_id = $2`,
        [runId, webhookId],
      );
      await incrementMetric(client, runId, 'skipped_no_change');
    } else {
      outcome = 'processed';
      await client.query(
        `INSERT INTO customer_support_orders
           (run_id, order_id, shop_domain, customer_email, financial_status, fulfillment_status,
            total_price, shipping_city, support_note, projected_hash, source_updated_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
         ON CONFLICT (run_id, order_id) DO UPDATE SET
           shop_domain = EXCLUDED.shop_domain,
           customer_email = EXCLUDED.customer_email,
           financial_status = EXCLUDED.financial_status,
           fulfillment_status = EXCLUDED.fulfillment_status,
           total_price = EXCLUDED.total_price,
           shipping_city = EXCLUDED.shipping_city,
           support_note = EXCLUDED.support_note,
           projected_hash = EXCLUDED.projected_hash,
           source_updated_at = EXCLUDED.source_updated_at,
           updated_at = now()`,
        [
          runId,
          orderId,
          shopDomain,
          projection.customer_email,
          projection.financial_status,
          projection.fulfillment_status,
          projection.total_price,
          projection.shipping_city,
          projection.support_note,
          projectedHash,
          incomingUpdatedAt,
        ],
      );
      // Idempotent side effect: UNIQUE (run_id, webhook_id) means a replayed job
      // can never write a second row.
      await client.query(
        `INSERT INTO support_effects (run_id, order_id, webhook_id, projected_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (run_id, webhook_id) DO NOTHING`,
        [runId, orderId, webhookId, projectedHash],
      );
      await client.query(
        `UPDATE webhook_inbox
         SET process_status = 'processed', processed_at = now(), last_error = NULL
         WHERE run_id = $1 AND webhook_id = $2`,
        [runId, webhookId],
      );
      await incrementMetric(client, runId, 'processed');
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  if (!outcome) {
    throw new Error('webhook processing produced no outcome');
  }

  const durationMs = Date.now() - startedAt;

  if (row.fail_mode === 'crash-after-write' && attempt === 1) {
    // Committed the effect, then died before reporting completion. BullMQ
    // retries; the retry hits the terminal status and writes nothing twice.
    logger.warn({ msg: 'simulated crash after write', runId, webhookId, orderId, jobId: job.id });
    throw new Error('simulated crash after write');
  }

  logger.info({
    msg: `webhook ${outcome}`,
    type: outcome,
    runId,
    webhookId,
    topic: row.topic,
    orderId,
    jobId: job.id,
    attempt,
    durationMs,
  });
  await runtime.publish(runId, {
    type: outcome,
    webhookId,
    topic: row.topic,
    orderId,
    jobId: job.id,
    attempt,
    durationMs,
  });
}
