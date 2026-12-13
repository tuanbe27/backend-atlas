import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import pino from 'pino';
import { runMigrations } from '../shared/migrate';
import { publishTraceEvent, TraceEvent, traceChannel } from '../shared/trace';
import { createTraceRecorder } from '../test-support/trace-recorder';
import { createSqsClient, ensureSqsQueues } from './sqs-client';
import { createSqsOrderFlow } from './sqs-order-flow';
import { createSqsWorker, SqsWorkerContext } from './sqs-worker';

async function waitFor(condition: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('condition not met within timeout');
}

describe('sqs order flow via ElasticMQ (integration)', () => {
  let pg: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let elasticmq: StartedTestContainer;
  let databaseUrl: string;
  let redisUrl: string;
  let sqsEndpoint: string;
  let pool: Pool;
  let pub: Redis;
  let sqs: SQSClient;
  let queueUrl: string;
  let dlqUrl: string;
  let workerCtx: SqsWorkerContext;

  beforeAll(async () => {
    pg = await new PostgreSqlContainer('postgres:16-alpine').start();
    redis = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withCommand(['redis-server', '--maxmemory', '64mb', '--maxmemory-policy', 'noeviction'])
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();
    elasticmq = await new GenericContainer('softwaremill/elasticmq-native:latest')
      .withExposedPorts(9324)
      .withWaitStrategy(Wait.forListeningPorts())
      .start();

    databaseUrl = pg.getConnectionUri();
    redisUrl = `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`;
    sqsEndpoint = `http://${elasticmq.getHost()}:${elasticmq.getMappedPort(9324)}`;

    await runMigrations(databaseUrl);

    pool = new Pool({ connectionString: databaseUrl });
    pub = new Redis(redisUrl);
    sqs = createSqsClient(sqsEndpoint);

    const ensured = await ensureSqsQueues(sqs, {
      queueName: 'orders-sqs-test',
      dlqName: 'orders-sqs-test-dlq',
      visibilityTimeoutSeconds: 2,
      maxReceiveCount: 3,
    });
    queueUrl = ensured.queueUrl;
    dlqUrl = ensured.dlqUrl;

    workerCtx = await createSqsWorker({
      databaseUrl,
      redisUrl,
      sqsEndpoint,
      queueName: 'orders-sqs-test',
      dlqName: 'orders-sqs-test-dlq',
      visibilityTimeoutSeconds: 2,
      maxReceiveCount: 3,
      waitTimeSeconds: 1,
      logger: pino({ level: 'silent' }),
    });
  }, 120000);

  afterAll(async () => {
    await workerCtx.close();
    sqs.destroy();
    pub.disconnect();
    await pool.end();
    await elasticmq.stop();
    await redis.stop();
    await pg.stop();
  });

  function createFlow() {
    return createSqsOrderFlow({
      pool,
      sqs,
      queueUrl,
      dlqUrl,
      publish: (runId, event) => publishTraceEvent(pub, runId, event),
      runTtlHours: 1,
      log: () => undefined,
    });
  }

  async function subscribe(runId: string, fixture?: { id: string; testName: string }) {
    const sub = new Redis(redisUrl);
    const events: TraceEvent[] = [];
    const recorder = fixture && createTraceRecorder({
      pool, runId, fixtureId: fixture.id, testFile: __filename, testName: fixture.testName,
    });
    sub.on('message', (_ch, message) => {
      const event = JSON.parse(message) as TraceEvent;
      events.push(event);
      recorder?.record(event);
    });
    await sub.subscribe(traceChannel(runId));
    return { sub, events, recorder };
  }

  it('processes an order and deletes the message from SQS', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events } = await subscribe(runId);

    try {
      await flow.createOrder(runId, { orderId: 'sqs-ok-1' });

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'sqs-ok-1'",
          [runId],
        );
        return rows[0]?.status === 'done';
      }, 10000);

      const effects = await pool.query(
        "SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1 AND order_id = 'sqs-ok-1'",
        [runId],
      );
      expect(effects.rows[0].n).toBe(1);

      await waitFor(
        async () => events.some((e) => e.type === 'completed' && e.orderId === 'sqs-ok-1'),
        3000,
      );
      // 'enqueued' is published by the API after SendMessage returns, so the worker
      // may legitimately emit 'started' first. Only worker events are ordered.
      const types = events.map((e) => e.type);
      expect(types.filter((t) => t === 'enqueued')).toHaveLength(1);
      expect(types.filter((t) => t !== 'enqueued')).toEqual([
        'started',
        'effect_written',
        'completed',
      ]);
    } finally {
      await sub.unsubscribe(traceChannel(runId));
      sub.disconnect();
    }
  }, 20000);

  it('redelivers after visibility timeout on transient failures and succeeds', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();

    await flow.createOrder(runId, { orderId: 'sqs-transient-1', failMode: 'transient:2' });

    await waitFor(async () => {
      const { rows } = await pool.query(
        "SELECT status, attempts FROM orders WHERE run_id = $1 AND order_id = 'sqs-transient-1'",
        [runId],
      );
      return rows[0]?.status === 'done' && rows[0]?.attempts === 3;
    }, 15000);

    const effects = await pool.query(
      "SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1 AND order_id = 'sqs-transient-1'",
      [runId],
    );
    expect(effects.rows[0].n).toBe(1);
  }, 25000);

  it('moves message to DLQ via RedrivePolicy after maxReceiveCount and supports redrive', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();

    await flow.createOrder(runId, { orderId: 'sqs-perm-1', failMode: 'permanent' });

    await waitFor(async () => {
      const dlq = await flow.getDlq(runId);
      return dlq.jobs.some((j) => j.orderId === 'sqs-perm-1');
    }, 15000);

    const runBefore = await flow.getRun(runId);
    expect(runBefore.orders[0]?.status).toBe('dead');

    const redriveRes = await flow.redrive(runId, { orderId: 'sqs-perm-1', failMode: 'none' });
    expect(redriveRes.redriven).toEqual(['sqs-perm-1']);

    await waitFor(async () => {
      const { rows } = await pool.query(
        "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'sqs-perm-1'",
        [runId],
      );
      return rows[0]?.status === 'done';
    }, 10000);

    const dlqAfter = await flow.getDlq(runId);
    expect(dlqAfter.jobs).toHaveLength(0);
  }, 30000);

  it('redelivers when DeleteMessage is skipped and stays idempotent', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events, recorder } = await subscribe(runId, {
      id: 'l1-sqs-skip-delete',
      testName: 'redelivers when DeleteMessage is skipped and stays idempotent',
    });

    try {
      await flow.createOrder(runId, { orderId: 'sqs-skip-del-1', failMode: 'skip-delete' });

      await waitFor(
        async () => events.some((e) => e.type === 'completed' && e.orderId === 'sqs-skip-del-1'),
        15000,
      );

      expect(events.some((e) => e.type === 'delete_skipped')).toBe(true);
      expect(events.some((e) => e.type === 'effect_duplicate_skipped')).toBe(true);

      const effects = await pool.query(
        "SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1 AND order_id = 'sqs-skip-del-1'",
        [runId],
      );
      expect(effects.rows[0].n).toBe(1);
    } finally {
      await sub.unsubscribe(traceChannel(runId));
      sub.disconnect();
    }
    if (recorder) await recorder.write();
  }, 25000);

  it('deduplicates duplicate SQS messages for the same order', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();

    await flow.createOrder(runId, { orderId: 'sqs-dup-1' });
    // Send a raw duplicate SQS message for the same (runId, orderId).
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: JSON.stringify({
          runId,
          orderId: 'sqs-dup-1',
          correlationId: 'dup-corr',
          failMode: 'none',
        }),
      }),
    );

    await waitFor(async () => {
      const { rows } = await pool.query(
        "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'sqs-dup-1'",
        [runId],
      );
      return rows[0]?.status === 'done';
    }, 10000);

    // Give the worker a moment to process any duplicate message.
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const effects = await pool.query(
      "SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1 AND order_id = 'sqs-dup-1'",
      [runId],
    );
    expect(effects.rows[0].n).toBe(1);
  }, 20000);
});
