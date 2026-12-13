import { randomUUID } from 'node:crypto';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import pino from 'pino';
import { runMigrations } from './shared/migrate';
import { createOrderFlow } from './shared/order-flow';
import { createQueueEventsHandler } from './shared/queue-events';
import {
  ORDERS_DLQ,
  ORDERS_QUEUE,
  ORDERS_QUEUE_DEFAULT_JOB_OPTIONS,
  OrderJobData,
  redisConnection,
} from './shared/queue';
import { publishTraceEvent, TraceEvent, traceChannel } from './shared/trace';
import { createTraceRecorder } from './test-support/trace-recorder';
import { createOrderWorker } from './worker/worker';

async function waitFor(condition: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('condition not met within timeout');
}

describe('order flow (integration)', () => {
  let pg: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let databaseUrl: string;
  let redisUrl: string;
  let pool: Pool;
  let queue: Queue<OrderJobData>;
  let dlq: Queue<OrderJobData>;
  let pub: Redis;
  let workerCtx: ReturnType<typeof createOrderWorker>;
  let queueEventsCtx: ReturnType<typeof createQueueEventsHandler>;

  beforeAll(async () => {
    pg = await new PostgreSqlContainer('postgres:16-alpine').start();
    redis = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withCommand(['redis-server', '--maxmemory', '64mb', '--maxmemory-policy', 'noeviction'])
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();

    databaseUrl = pg.getConnectionUri();
    redisUrl = `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`;

    await runMigrations(databaseUrl);

    pool = new Pool({ connectionString: databaseUrl });
    queue = new Queue<OrderJobData>(ORDERS_QUEUE, {
      connection: redisConnection(redisUrl),
      defaultJobOptions: ORDERS_QUEUE_DEFAULT_JOB_OPTIONS,
    });
    dlq = new Queue<OrderJobData>(ORDERS_DLQ, {
      connection: redisConnection(redisUrl),
    });
    pub = new Redis(redisUrl);

    workerCtx = createOrderWorker(databaseUrl, redisUrl, pino({ level: 'silent' }));
    queueEventsCtx = createQueueEventsHandler(
      {
        pool,
        queue,
        dlq,
        publish: (runId, event) => publishTraceEvent(pub, runId, event),
        redisUrl,
      },
      pino({ level: 'silent' }),
    );
  }, 120000);

  afterAll(async () => {
    await queueEventsCtx.close();
    await workerCtx.close();
    pub.disconnect();
    await dlq.close();
    await queue.close();
    await pool.end();
    await redis.stop();
    await pg.stop();
  });

  function createFlow() {
    return createOrderFlow({
      pool,
      queue,
      dlq,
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

  it('processes an order and emits the success trace sequence', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events } = await subscribe(runId);

    try {
      await flow.createOrder(runId, { orderId: 'order-1' });

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'order-1'",
          [runId],
        );
        return rows[0]?.status === 'done' && events.some((e) => e.type === 'completed');
      }, 5000);

      const { rows: effectRows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(effectRows[0].n).toBe(1);

      const { rows: orderRows } = await pool.query(
        "SELECT attempts FROM orders WHERE run_id = $1 AND order_id = 'order-1'",
        [runId],
      );
      expect(orderRows[0].attempts).toBe(1);

      expect(events.map((e) => e.type)).toEqual([
        'enqueued',
        'started',
        'effect_written',
        'completed',
      ]);
    } finally {
      sub.disconnect();
    }
  }, 15000);

  it('keeps exactly one effect when the same order is enqueued twice', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events } = await subscribe(runId);

    try {
      await flow.createOrder(runId, { orderId: 'dup' });
      await flow.createOrder(runId, { orderId: 'dup' });

      await waitFor(async () => {
        const completed = events.filter((e) => e.type === 'completed').length;
        return completed === 2;
      }, 5000);

      const { rows: effectRows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(effectRows[0].n).toBe(1);

      expect(events.filter((e) => e.type === 'effect_written')).toHaveLength(1);
      expect(events.filter((e) => e.type === 'effect_duplicate_skipped')).toHaveLength(1);
    } finally {
      sub.disconnect();
    }
  }, 15000);

  it('retries transient failures and succeeds on the final attempt', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events, recorder } = await subscribe(runId, {
      id: 'l1-transient-retry',
      testName: 'retries transient failures and succeeds on the final attempt',
    });

    try {
      await flow.createOrder(runId, { orderId: 'transient', failMode: 'transient:2' });

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'transient'",
          [runId],
        );
        return rows[0]?.status === 'done' && events.some((e) => e.type === 'completed');
      }, 10000);

      const { rows: effectRows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(effectRows[0].n).toBe(1);

      const { rows: orderRows } = await pool.query(
        "SELECT attempts FROM orders WHERE run_id = $1 AND order_id = 'transient'",
        [runId],
      );
      expect(orderRows[0].attempts).toBe(3);

      const retries = events.filter((e) => e.type === 'retry_scheduled');
      expect(retries).toHaveLength(2);
      expect(retries[0].attempt).toBe(2);
      expect(retries[0].delay).toBe(500);
      expect(retries[1].attempt).toBe(3);
      expect(retries[1].delay).toBe(1000);
    } finally {
      sub.disconnect();
    }
    if (recorder) await recorder.write();
  }, 15000);

  it('rolls back the effect when the worker throws after insert', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events } = await subscribe(runId);

    try {
      await flow.createOrder(runId, { orderId: 'tx', failMode: 'throw-after-insert' });

      await waitFor(async () => events.some((e) => e.type === 'retry_scheduled'), 5000);

      const { rows: effectRows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(effectRows[0].n).toBe(0);
    } finally {
      sub.disconnect();
    }
  }, 15000);

  it('dead-letters a permanent failure and redrives safely', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events, recorder } = await subscribe(runId, {
      id: 'l1-dlq-redrive',
      testName: 'dead-letters a permanent failure and redrives safely',
    });

    try {
      await flow.createOrder(runId, { orderId: 'perm', failMode: 'permanent' });

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'perm'",
          [runId],
        );
        return rows[0]?.status === 'dead' && events.some((e) => e.type === 'dead_lettered');
      }, 10000);

      const { rows: effectRows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(effectRows[0].n).toBe(0);

      const dlq = await flow.getDlq(runId);
      expect(dlq.jobs).toHaveLength(1);
      expect(dlq.jobs[0].orderId).toBe('perm');

      const { redriven } = await flow.redrive(runId, { orderId: 'perm', failMode: 'none' });
      expect(redriven).toEqual(['perm']);

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'perm'",
          [runId],
        );
        return rows[0]?.status === 'done' && events.some((e) => e.type === 'completed');
      }, 10000);

      const { rows: effectRows2 } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(effectRows2[0].n).toBe(1);

      const dlqAfter = await flow.getDlq(runId);
      expect(dlqAfter.jobs).toHaveLength(0);
    } finally {
      sub.disconnect();
    }
    if (recorder) await recorder.write();
  }, 30000);

  it('redriving twice processes the order once, empties the DLQ and keeps one effect', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events } = await subscribe(runId);

    try {
      await flow.createOrder(runId, { orderId: 'redrive-twice', failMode: 'permanent' });

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'redrive-twice'",
          [runId],
        );
        return rows[0]?.status === 'dead' && events.some((e) => e.type === 'dead_lettered');
      }, 10000);

      const first = await flow.redrive(runId, { orderId: 'redrive-twice', failMode: 'none' });
      expect(first.redriven).toEqual(['redrive-twice']);

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'redrive-twice'",
          [runId],
        );
        return rows[0]?.status === 'done';
      }, 10000);

      const firstDlq = await flow.getDlq(runId);
      expect(firstDlq.jobs).toHaveLength(0);

      const second = await flow.redrive(runId, { orderId: 'redrive-twice', failMode: 'none' });
      expect(second.redriven).toEqual([]);

      await new Promise((resolve) => setTimeout(resolve, 500));

      const { rows } = await pool.query(
        "SELECT status, attempts FROM orders WHERE run_id = $1 AND order_id = 'redrive-twice'",
        [runId],
      );
      expect(rows[0].status).toBe('done');
      expect(rows[0].attempts).toBe(1);

      const { rows: effectRows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(effectRows[0].n).toBe(1);

      const dlqAfter = await flow.getDlq(runId);
      expect(dlqAfter.jobs).toHaveLength(0);

      expect(events.filter((e) => e.type === 'completed')).toHaveLength(1);
      expect(events.filter((e) => e.type === 'effect_written')).toHaveLength(1);
    } finally {
      sub.disconnect();
    }
  }, 30000);

  it('redriving concurrently creates one job, one effect and empties the DLQ', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events } = await subscribe(runId);

    try {
      await flow.createOrder(runId, { orderId: 'redrive-concurrent', failMode: 'permanent' });

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'redrive-concurrent'",
          [runId],
        );
        return rows[0]?.status === 'dead' && events.some((e) => e.type === 'dead_lettered');
      }, 10000);

      await Promise.all([
        flow.redrive(runId, { orderId: 'redrive-concurrent', failMode: 'none' }),
        flow.redrive(runId, { orderId: 'redrive-concurrent', failMode: 'none' }),
      ]);

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'redrive-concurrent'",
          [runId],
        );
        return rows[0]?.status === 'done';
      }, 10000);

      await new Promise((resolve) => setTimeout(resolve, 500));

      expect(events.filter((e) => e.type === 'completed')).toHaveLength(1);

      const { rows: effectRows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(effectRows[0].n).toBe(1);

      const dlqAfter = await flow.getDlq(runId);
      expect(dlqAfter.jobs).toHaveLength(0);
    } finally {
      sub.disconnect();
    }
  }, 30000);

  it('keeps one effect across 20 concurrent enqueues of the same order', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events } = await subscribe(runId);

    try {
      await Promise.all(
        Array.from({ length: 20 }, () => flow.createOrder(runId, { orderId: 'dup20' })),
      );

      await waitFor(async () => {
        const completed = events.filter((e) => e.type === 'completed').length;
        return completed === 20;
      }, 15000);

      const { rows: effectRows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(effectRows[0].n).toBe(1);

      expect(events.filter((e) => e.type === 'effect_written')).toHaveLength(1);
      expect(events.filter((e) => e.type === 'effect_duplicate_skipped')).toHaveLength(19);

      const { rows: orderRows } = await pool.query(
        "SELECT attempts FROM orders WHERE run_id = $1 AND order_id = 'dup20'",
        [runId],
      );
      expect(orderRows[0].attempts).toBe(1);
    } finally {
      sub.disconnect();
    }
  }, 30000);

  it('does not overwrite attempts when a duplicate job retries after success', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events } = await subscribe(runId);

    try {
      await flow.createOrder(runId, { orderId: 'keep-attempts' });
      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'keep-attempts'",
          [runId],
        );
        return rows[0]?.status === 'done';
      }, 5000);

      await queue.add(
        'process-order',
        {
          runId,
          orderId: 'keep-attempts',
          correlationId: randomUUID(),
          failMode: 'transient:2',
        },
        { jobId: randomUUID() },
      );

      await waitFor(async () => {
        const completed = events.filter((e) => e.type === 'completed').length;
        return completed >= 2;
      }, 10000);

      const { rows } = await pool.query(
        "SELECT status, attempts FROM orders WHERE run_id = $1 AND order_id = 'keep-attempts'",
        [runId],
      );
      expect(rows[0].status).toBe('done');
      expect(rows[0].attempts).toBe(1);
    } finally {
      sub.disconnect();
    }
  }, 20000);
});
