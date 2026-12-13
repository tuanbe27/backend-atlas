import { spawn, ChildProcess } from 'node:child_process';
import path from 'node:path';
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

const LAB_ROOT = path.resolve(__dirname, '..');

async function waitFor(condition: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('condition not met within timeout');
}

function spawnWorkerProcess(
  databaseUrl: string,
  redisUrl: string,
): Promise<{ child: ChildProcess; exited: Promise<number | null> }> {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['dist/worker/main.js'], {
      cwd: LAB_ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl, REDIS_URL: redisUrl },
      stdio: 'ignore',
    });
    const exited = new Promise<number | null>((res) => {
      child.on('exit', (code) => res(code));
    });
    child.once('error', reject);
    child.once('spawn', () => resolve({ child, exited }));
  });
}

describe('worker lifecycle (integration)', () => {
  let pg: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let databaseUrl: string;
  let redisUrl: string;
  let pool: Pool;
  let queue: Queue<OrderJobData>;
  let dlq: Queue<OrderJobData>;
  let pub: Redis;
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

  it('drains the backlog after the worker restarts', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub } = await subscribe(runId);

    let workerCtx: ReturnType<typeof createOrderWorker> | undefined;
    try {
      // Worker not running yet.
      for (let i = 0; i < 5; i++) {
        await flow.createOrder(runId, { orderId: `backlog-${i}` });
      }
      await new Promise((resolve) => setTimeout(resolve, 500));

      const { rows: before } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(before[0].n).toBe(0);

      workerCtx = createOrderWorker(databaseUrl, redisUrl, pino({ level: 'silent' }));

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT COUNT(*)::int AS n FROM orders WHERE run_id = $1 AND status = 'done'",
          [runId],
        );
        return rows[0].n === 5;
      }, 15000);

      const { rows: after } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(after[0].n).toBe(5);
    } finally {
      if (workerCtx) await workerCtx.close();
      sub.disconnect();
    }
  }, 30000);

  it('recovers a crash-after-write job with one effect', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events, recorder } = await subscribe(runId, {
      id: 'l1-crash-after-write',
      testName: 'recovers a crash-after-write job with one effect',
    });

    try {
      await flow.createOrder(runId, { orderId: 'crash', failMode: 'crash-after-write' });

      const first = await spawnWorkerProcess(databaseUrl, redisUrl);
      await Promise.race([
        first.exited,
        new Promise((resolve) => setTimeout(resolve, 15000)),
      ]);

      // The worker must crash after COMMIT but before publishing 'completed'.
      await waitFor(async () => events.some((e) => e.type === 'worker_crashed'), 5000);
      const crashIndex = events.findIndex((e) => e.type === 'worker_crashed');
      const completedIndex = events.findIndex((e) => e.type === 'completed');
      expect(crashIndex).toBeGreaterThanOrEqual(0);
      expect(completedIndex === -1 || completedIndex > crashIndex).toBe(true);

      const { rows: afterCrash } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(afterCrash[0].n).toBe(1);

      const second = await spawnWorkerProcess(databaseUrl, redisUrl);
      try {
        await waitFor(async () => {
          const { rows } = await pool.query(
            "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'crash'",
            [runId],
          );
          return rows[0]?.status === 'done' && events.some((e) => e.type === 'stalled');
        }, 20000);
      } finally {
        second.child.kill('SIGTERM');
        await second.exited;
      }

      const { rows: finalEffects } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(finalEffects[0].n).toBe(1);
    } finally {
      sub.disconnect();
    }
    if (recorder) await recorder.write();
  }, 60000);
});
