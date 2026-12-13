import { INestApplication } from '@nestjs/common';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import { createWebhookApp } from './api/app.module';
import { sweep } from './shared/flow';
import { signRawBody } from './shared/hmac';
import { runMigrations } from './shared/migrate';
import { createRuntime, WebhookRuntime } from './shared/runtime';
import { TraceEvent, traceChannel } from './shared/trace';
import { createTraceRecorder } from './test-support/trace-recorder';
import { createWebhookWorker } from './worker/worker';

const CURRENT_SECRET = 'lab2-secret-current';
const PREVIOUS_SECRET = 'lab2-secret-previous';

async function waitFor(
  condition: () => Promise<boolean>,
  timeoutMs = 20000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe('Shopify webhook pipeline (integration)', () => {
  let pg: StartedPostgreSqlContainer;
  let redisContainer: StartedTestContainer;
  let databaseUrl: string;
  let redisUrl: string;
  let pool: Pool;
  let runtime: WebhookRuntime;
  let app: INestApplication;
  let workerCtx: ReturnType<typeof createWebhookWorker>;

  beforeAll(async () => {
    pg = await new PostgreSqlContainer('postgres:16-alpine').start();
    redisContainer = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withCommand(['redis-server', '--maxmemory', '64mb', '--maxmemory-policy', 'noeviction'])
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();

    databaseUrl = pg.getConnectionUri();
    redisUrl = `redis://${redisContainer.getHost()}:${redisContainer.getMappedPort(6379)}`;

    await runMigrations(databaseUrl);

    pool = new Pool({ connectionString: databaseUrl });
    runtime = createRuntime({
      config: {
        databaseUrl,
        redisUrl,
        webhookSecretCurrent: CURRENT_SECRET,
        webhookSecretPrevious: '',
        sweepIntervalMs: 0,
      },
      pool,
    });
    app = await createWebhookApp(runtime, 'silent');
    await app.init();
    workerCtx = createWebhookWorker(runtime, pino({ level: 'silent' }));
  }, 180000);

  afterAll(async () => {
    await workerCtx.close();
    await app.close();
    await runtime.close();
    await pool.end();
    await redisContainer.stop();
    await pg.stop();
  });

  const server = () => app.getHttpServer();

  async function createRun(targetApp: INestApplication = app): Promise<string> {
    const res = await request(targetApp.getHttpServer()).post('/runs').expect(201);
    return res.body.runId as string;
  }

  let finishTrace: (() => Promise<void>) | undefined;

  if (process.env.TRACE_EXPORT_DIR) {
    afterEach(async () => {
      const finish = finishTrace;
      finishTrace = undefined;
      if (finish) await finish();
    }, 10000);
  }

  async function subscribeTrace(
    runId: string,
    fixtureId: string,
    testName: string,
    lastWebhookId: string,
    lastType: TraceEvent['type'] = 'processed',
  ) {
    const recorder = createTraceRecorder({ pool, runId, fixtureId, testFile: __filename, testName });
    if (!recorder) return;

    const sub = new Redis(redisUrl);
    let receivedLast = false;
    sub.on('message', (_channel, message) => {
      const event = JSON.parse(message) as TraceEvent;
      recorder.record(event);
      if (event.type === lastType && event.webhookId === lastWebhookId) receivedLast = true;
    });
    try {
      await sub.subscribe(traceChannel(runId));
    } catch (error) {
      sub.disconnect();
      throw error;
    }

    finishTrace = async () => {
      try {
        // DB status may advance just before the worker publishes its final event.
        await waitFor(async () => receivedLast, 5000, `trace ${fixtureId} to receive ${lastType}`);
      } finally {
        sub.disconnect();
      }
      await recorder.write();
    };
  }

  async function getMetrics(runId: string, targetApp: INestApplication = app) {
    const res = await request(targetApp.getHttpServer()).get(`/runs/${runId}/metrics`).expect(200);
    return res.body as Record<string, number>;
  }

  function sendWebhook(
    runId: string,
    body: string,
    options: {
      webhookId?: string;
      topic?: string;
      secret?: string;
      hmac?: string | null;
      failMode?: string;
      shopDomain?: string;
      triggeredAt?: string;
      targetApp?: INestApplication;
    } = {},
  ) {
    const targetApp = options.targetApp ?? app;
    const req = request(targetApp.getHttpServer())
      .post(`/runs/${runId}/webhooks/shopify`)
      .set('Content-Type', 'application/json')
      .set('X-Shopify-Webhook-Id', options.webhookId ?? 'wh-default')
      .set('X-Shopify-Topic', options.topic ?? 'orders/create');

    if (options.hmac !== null) {
      req.set(
        'X-Shopify-Hmac-Sha256',
        options.hmac ?? signRawBody(options.secret ?? CURRENT_SECRET, body),
      );
    }
    if (options.failMode) req.set('X-Lab-Fail-Mode', options.failMode);
    if (options.shopDomain) req.set('X-Shopify-Shop-Domain', options.shopDomain);
    if (options.triggeredAt) req.set('X-Shopify-Triggered-At', options.triggeredAt);

    return req.send(body);
  }

  async function inboxRow(runId: string, webhookId: string) {
    const { rows } = await pool.query(
      'SELECT process_status, enqueue_status, attempts FROM webhook_inbox WHERE run_id = $1 AND webhook_id = $2',
      [runId, webhookId],
    );
    return rows[0] as { process_status: string; enqueue_status: string; attempts: number } | undefined;
  }

  async function waitForStatus(runId: string, webhookId: string, statuses: string[]) {
    await waitFor(
      async () => {
        const row = await inboxRow(runId, webhookId);
        return row !== undefined && statuses.includes(row.process_status);
      },
      20000,
      `webhook ${webhookId} to reach ${statuses.join('|')}`,
    );
  }

  async function effectsCount(runId: string, orderId: string): Promise<number> {
    const { rows } = await pool.query(
      'SELECT COUNT(*)::int AS n FROM support_effects WHERE run_id = $1 AND order_id = $2',
      [runId, orderId],
    );
    return rows[0].n as number;
  }

  const CS_BASE = {
    email: 'giao@example.com',
    financial_status: 'paid',
    fulfillment_status: null,
    total_price: '99.00',
    shipping_address: { city: 'Hà Nội' },
    note: null,
  };

  function orderBody(
    orderId: number,
    updatedAt: string,
    overrides: Record<string, unknown> = {},
  ): string {
    return JSON.stringify({ id: orderId, updated_at: updatedAt, ...CS_BASE, ...overrides });
  }

  // ---------------------------------------------------------------------------
  // T1 — raw-body HMAC
  // ---------------------------------------------------------------------------
  describe('T1 raw-body HMAC & timing-safe compare', () => {
    it('signs the exact raw body (Unicode + spacing) and rejects any re-serialization', async () => {
      const runId = await createRun();
      const rawBody =
        '{ "id": 101,   "updated_at": "2026-05-01T10:00:00Z", "note": "Giao Đống Đa" }';

      const accepted = await sendWebhook(runId, rawBody, { webhookId: 'wh-t1-raw' }).expect(200);
      expect(accepted.body).toMatchObject({ status: 'accepted', enqueued: true });

      await waitForStatus(runId, 'wh-t1-raw', ['processed']);
      const order = await request(server()).get(`/runs/${runId}/orders/101`).expect(200);
      expect(order.body.supportNote).toBe('Giao Đống Đa');
      expect(order.body.effectsCount).toBe(1);

      // Same JSON, whitespace stripped, but the signature still covers the padded body.
      const compactBody =
        '{"id":101,"updated_at":"2026-05-01T10:00:00Z","note":"Giao Đống Đa"}';
      await sendWebhook(runId, compactBody, {
        webhookId: 'wh-t1-whitespace',
        hmac: signRawBody(CURRENT_SECRET, rawBody),
      }).expect(401);

      await sendWebhook(runId, rawBody, {
        webhookId: 'wh-t1-missing',
        hmac: null,
      }).expect(401);
      await sendWebhook(runId, rawBody, {
        webhookId: 'wh-t1-wrong',
        hmac: signRawBody('not-the-secret', rawBody),
      }).expect(401);
      // Length mismatch must be rejected without throwing (timingSafeEqual would).
      await sendWebhook(runId, rawBody, { webhookId: 'wh-t1-short', hmac: 'abc' }).expect(401);

      for (const webhookId of [
        'wh-t1-whitespace',
        'wh-t1-missing',
        'wh-t1-wrong',
        'wh-t1-short',
      ]) {
        expect(await inboxRow(runId, webhookId)).toBeUndefined();
      }

      const metrics = await getMetrics(runId);
      expect(metrics.received).toBe(5);
      expect(metrics.rejected_hmac).toBe(4);
      expect(metrics.processed).toBe(1);
    });

    it('rejects a webhook without X-Shopify-Webhook-Id with 400', async () => {
      const runId = await createRun();
      const body = orderBody(102, '2026-05-01T10:00:00Z');
      const res = await request(server())
        .post(`/runs/${runId}/webhooks/shopify`)
        .set('Content-Type', 'application/json')
        .set('X-Shopify-Topic', 'orders/create')
        .set('X-Shopify-Hmac-Sha256', signRawBody(CURRENT_SECRET, body))
        .send(body);
      expect(res.status).toBe(400);
    });
  });

  // ---------------------------------------------------------------------------
  // T2 — secret rotation
  // ---------------------------------------------------------------------------
  describe('T2 secret rotation', () => {
    it('accepts CURRENT and PREVIOUS, rejects an unknown secret', async () => {
      const rotatingRuntime = createRuntime({
        config: {
          databaseUrl,
          redisUrl,
          webhookSecretCurrent: 'rotated-current',
          webhookSecretPrevious: PREVIOUS_SECRET,
          sweepIntervalMs: 0,
        },
        pool,
      });
      const rotatingApp = await createWebhookApp(rotatingRuntime, 'silent');
      await rotatingApp.init();

      try {
        const runId = await createRun(rotatingApp);
        const body = orderBody(201, '2026-05-01T10:00:00Z');

        await sendWebhook(runId, body, {
          webhookId: 'wh-t2-current',
          secret: 'rotated-current',
          targetApp: rotatingApp,
        }).expect(200);

        await sendWebhook(runId, body, {
          webhookId: 'wh-t2-previous',
          secret: PREVIOUS_SECRET,
          targetApp: rotatingApp,
        }).expect(200);

        await sendWebhook(runId, body, {
          webhookId: 'wh-t2-unknown',
          secret: 'some-other-secret',
          targetApp: rotatingApp,
        }).expect(401);

        const metrics = await getMetrics(runId, rotatingApp);
        expect(metrics.received).toBe(3);
        expect(metrics.rejected_hmac).toBe(1);
      } finally {
        await rotatingApp.close();
        await rotatingRuntime.close();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // T3 — concurrent duplicate deliveries
  // ---------------------------------------------------------------------------
  describe('T3 duplicate delivery race', () => {
    it('stores one inbox row and one effect for 10 concurrent identical deliveries', async () => {
      const runId = await createRun();
      if (process.env.TRACE_EXPORT_DIR) {
        await subscribeTrace(
          runId,
          'l2-dedup',
          'stores one inbox row and one effect for 10 concurrent identical deliveries',
          'wh-t3-race',
        );
      }
      const body = orderBody(301, '2026-05-01T10:00:00Z');

      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          sendWebhook(runId, body, { webhookId: 'wh-t3-race' }),
        ),
      );
      for (const res of responses) expect(res.status).toBe(200);

      await waitFor(async () => (await getMetrics(runId)).processed === 1, 20000, 'processed=1');

      const { rows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM webhook_inbox WHERE run_id = $1 AND webhook_id = $2',
        [runId, 'wh-t3-race'],
      );
      expect(rows[0].n).toBe(1);
      expect(await effectsCount(runId, '301')).toBe(1);

      const metrics = await getMetrics(runId);
      expect(metrics.received).toBe(10);
      expect(metrics.duplicate_delivery).toBe(9);
      expect(metrics.processed).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // T4 — semantic projection hash diff
  // ---------------------------------------------------------------------------
  describe('T4 semantic diff on orders/updated', () => {
    it('ignores noise outside the projection and only writes effects on real changes', async () => {
      const runId = await createRun();
      if (process.env.TRACE_EXPORT_DIR) {
        await subscribeTrace(
          runId,
          'l2-noise',
          'ignores noise outside the projection and only writes effects on real changes',
          'wh-t4-3',
        );
      }

      await sendWebhook(runId, orderBody(401, '2026-05-01T10:00:00Z'), {
        webhookId: 'wh-t4-1',
        topic: 'orders/updated',
      }).expect(200);
      await waitForStatus(runId, 'wh-t4-1', ['processed']);
      expect(await effectsCount(runId, '401')).toBe(1);
      expect((await getMetrics(runId)).processed).toBe(1);

      // Only browser_ip changed: all six support fields are identical.
      await sendWebhook(runId, orderBody(401, '2026-05-01T10:01:00Z', { browser_ip: '1.2.3.4' }), {
        webhookId: 'wh-t4-2',
        topic: 'orders/updated',
      }).expect(200);
      await waitForStatus(runId, 'wh-t4-2', ['skipped_no_change']);

      let metrics = await getMetrics(runId);
      expect(metrics.skipped_no_change).toBe(1);
      expect(await effectsCount(runId, '401')).toBe(1);

      const afterNoChange = await request(server()).get(`/runs/${runId}/orders/401`).expect(200);
      expect(afterNoChange.body.sourceUpdatedAt).toBe('2026-05-01T10:01:00.000Z');

      await sendWebhook(
        runId,
        orderBody(401, '2026-05-01T10:02:00Z', { fulfillment_status: 'fulfilled' }),
        { webhookId: 'wh-t4-3', topic: 'orders/updated' },
      ).expect(200);
      await waitForStatus(runId, 'wh-t4-3', ['processed']);

      metrics = await getMetrics(runId);
      expect(metrics.processed).toBe(2);
      expect(await effectsCount(runId, '401')).toBe(2);

      const final = await request(server()).get(`/runs/${runId}/orders/401`).expect(200);
      expect(final.body.fulfillmentStatus).toBe('fulfilled');
      expect(final.body.sourceUpdatedAt).toBe('2026-05-01T10:02:00.000Z');
    });
  });

  // ---------------------------------------------------------------------------
  // T5 — out-of-order updated_at guard
  // ---------------------------------------------------------------------------
  describe('T5 out-of-order updated_at', () => {
    it('drops a late event whose updated_at is older than the stored watermark', async () => {
      const runId = await createRun();
      if (process.env.TRACE_EXPORT_DIR) {
        await subscribeTrace(
          runId,
          'l2-stale',
          'drops a late event whose updated_at is older than the stored watermark',
          'wh-t5-old',
          'skipped_stale',
        );
      }

      await sendWebhook(
        runId,
        orderBody(501, '2026-05-01T10:05:00Z', { fulfillment_status: 'fulfilled' }),
        { webhookId: 'wh-t5-new', topic: 'orders/updated' },
      ).expect(200);
      await waitForStatus(runId, 'wh-t5-new', ['processed']);

      await sendWebhook(
        runId,
        orderBody(501, '2026-05-01T10:01:00Z', { fulfillment_status: 'unfulfilled' }),
        { webhookId: 'wh-t5-old', topic: 'orders/updated' },
      ).expect(200);
      await waitForStatus(runId, 'wh-t5-old', ['skipped_stale']);

      const metrics = await getMetrics(runId);
      expect(metrics.skipped_stale).toBe(1);
      expect(metrics.processed).toBe(1);

      const order = await request(server()).get(`/runs/${runId}/orders/501`).expect(200);
      expect(order.body.fulfillmentStatus).toBe('fulfilled');
      expect(order.body.sourceUpdatedAt).toBe('2026-05-01T10:05:00.000Z');
      expect(await effectsCount(runId, '501')).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // T6 — durable inbox, sweeper recovery, DB failure
  // ---------------------------------------------------------------------------
  describe('T6 durable inbox + sweeper', () => {
    it('recovers a webhook whose enqueue failed and never answers 200 on a DB error', async () => {
      const runId = await createRun();
      if (process.env.TRACE_EXPORT_DIR) {
        await subscribeTrace(
          runId,
          'l2-sweeper',
          'recovers a webhook whose enqueue failed and never answers 200 on a DB error',
          'wh-t6-enqueue-failed',
        );
      }
      const body = orderBody(601, '2026-05-01T10:00:00Z');

      const accepted = await sendWebhook(runId, body, {
        webhookId: 'wh-t6-enqueue-failed',
        failMode: 'enqueue-error',
      }).expect(200);
      expect(accepted.body).toMatchObject({ status: 'accepted', enqueued: false });

      const pending = await inboxRow(runId, 'wh-t6-enqueue-failed');
      expect(pending?.enqueue_status).toBe('pending');

      // Background timer sweeps use a grace window so they do not race in-flight requests.
      const guardedSweep = await sweep(runtime, runId, 60_000);
      expect(guardedSweep.replayed).toBe(0);

      const tick = await request(server()).post(`/runs/${runId}/sweeper/tick`).expect(200);
      expect(tick.body.replayed).toBe(1);

      await waitForStatus(runId, 'wh-t6-enqueue-failed', ['processed']);
      const metrics = await getMetrics(runId);
      expect(metrics.replayed_from_inbox).toBe(1);
      expect(metrics.processed).toBe(1);
      expect(await effectsCount(runId, '601')).toBe(1);
    });

    it('returns 5xx (never 200) when the inbox write fails', async () => {
      const brokenPool = new Pool({ connectionString: databaseUrl });
      await brokenPool.end();

      const brokenRuntime = createRuntime({
        config: {
          databaseUrl,
          redisUrl,
          webhookSecretCurrent: CURRENT_SECRET,
          webhookSecretPrevious: '',
          sweepIntervalMs: 0,
        },
        pool: brokenPool,
      });
      const brokenApp = await createWebhookApp(brokenRuntime, 'silent');
      await brokenApp.init();

      try {
        const body = orderBody(602, '2026-05-01T10:00:00Z');
        // Valid UUID so the controller does not reject it before touching the DB.
        const res = await sendWebhook('0f000000-0000-4000-8000-000000000000', body, {
          webhookId: 'wh-t6-db-down',
          targetApp: brokenApp,
        });
        expect(res.status).toBeGreaterThanOrEqual(500);
      } finally {
        await brokenApp.close();
        await brokenRuntime.close();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // T7 — retry, idempotency, DLQ, replay
  // ---------------------------------------------------------------------------
  describe('T7 retry, idempotent effects, DLQ replay', () => {
    it('retries transient failures and replays a dead-lettered webhook exactly once', async () => {
      const runId = await createRun();
      if (process.env.TRACE_EXPORT_DIR) {
        await subscribeTrace(
          runId,
          'l2-retry-dlq-replay',
          'retries transient failures and replays a dead-lettered webhook exactly once',
          'wh-t7-permanent',
        );
      }

      await sendWebhook(runId, orderBody(701, '2026-05-01T10:00:00Z'), {
        webhookId: 'wh-t7-transient',
        failMode: 'transient-1',
      }).expect(200);
      await waitForStatus(runId, 'wh-t7-transient', ['processed']);

      let metrics = await getMetrics(runId);
      expect(metrics.retried).toBeGreaterThanOrEqual(1);
      expect(await effectsCount(runId, '701')).toBe(1);

      await sendWebhook(runId, orderBody(702, '2026-05-01T10:00:00Z'), {
        webhookId: 'wh-t7-permanent',
        failMode: 'permanent',
      }).expect(200);
      await waitForStatus(runId, 'wh-t7-permanent', ['dlq']);

      metrics = await getMetrics(runId);
      expect(metrics.dlq).toBe(1);
      expect(await effectsCount(runId, '702')).toBe(0);

      const replay = await request(server())
        .post(`/runs/${runId}/dlq/wh-t7-permanent/replay`)
        .send({})
        .expect(200);
      expect(replay.body).toMatchObject({ status: 'replayed', webhookId: 'wh-t7-permanent' });

      await waitForStatus(runId, 'wh-t7-permanent', ['processed']);

      const row = await inboxRow(runId, 'wh-t7-permanent');
      expect(row?.process_status).toBe('processed');
      expect(row?.attempts).toBe(1);
      expect(await effectsCount(runId, '702')).toBe(1);

      const finalMetrics = await getMetrics(runId);
      expect(finalMetrics.dlq).toBe(1);
      expect(finalMetrics.processed).toBe(2);
    });
  });
});
