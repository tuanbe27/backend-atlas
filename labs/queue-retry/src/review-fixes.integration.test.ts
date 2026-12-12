import { randomUUID } from 'node:crypto';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import pino from 'pino';
import { deadLetterJob } from './shared/dead-letter';
import { runMigrations } from './shared/migrate';
import { createOrderFlow } from './shared/order-flow';
import {
  ORDERS_DLQ,
  ORDERS_QUEUE,
  ORDERS_QUEUE_DEFAULT_JOB_OPTIONS,
  OrderJobData,
  redisConnection,
} from './shared/queue';
import { publishTraceEvent, TraceEvent, traceChannel } from './shared/trace';
import { createOrderWorker } from './worker/worker';

async function waitFor(condition: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('condition not met within timeout');
}

// NOTE: no QueueEvents handler is created in this suite. The API's QueueEvents
// mirror is intentionally absent so these tests prove the worker itself owns
// the DLQ / status='dead' transition (P4-7 item 1).
describe('release review fixes (integration)', () => {
  let pg: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let databaseUrl: string;
  let redisUrl: string;
  let pool: Pool;
  let queue: Queue<OrderJobData>;
  let dlq: Queue<OrderJobData>;
  let pub: Redis;
  let workerCtx: ReturnType<typeof createOrderWorker>;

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
  }, 120000);

  afterAll(async () => {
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

  async function subscribe(runId: string) {
    const sub = new Redis(redisUrl);
    const events: TraceEvent[] = [];
    sub.on('message', (_ch, message) => events.push(JSON.parse(message) as TraceEvent));
    await sub.subscribe(traceChannel(runId));
    return { sub, events };
  }

  it('dead-letters and marks the order dead with no QueueEvents handler', async () => {
    const flow = createFlow();
    const { runId } = await flow.createRun();
    const { sub, events } = await subscribe(runId);

    try {
      await flow.createOrder(runId, { orderId: 'perm-no-events', failMode: 'permanent' });

      await waitFor(async () => {
        const { rows } = await pool.query(
          "SELECT status FROM orders WHERE run_id = $1 AND order_id = 'perm-no-events'",
          [runId],
        );
        return rows[0]?.status === 'dead' && events.some((e) => e.type === 'dead_lettered');
      }, 20000);

      const jobs = await dlq.getJobs(['waiting', 'failed', 'delayed'], 0, -1, true);
      const mine = jobs.filter((job) => job.data.runId === runId);
      expect(mine).toHaveLength(1);
      expect(mine[0].data.orderId).toBe('perm-no-events');

      const { rows: effects } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM order_effects WHERE run_id = $1',
        [runId],
      );
      expect(effects[0].n).toBe(0);
    } finally {
      sub.disconnect();
    }
  }, 30000);

  it('adds only one DLQ job when the DLQ path is called twice', async () => {
    const runId = randomUUID();
    await pool.query("INSERT INTO runs (id, expires_at) VALUES ($1, now() + interval '1 hour')", [
      runId,
    ]);

    const job = {
      id: 'same-original-job',
      attemptsMade: 4,
      data: {
        runId,
        orderId: 'dlq-dup',
        correlationId: randomUUID(),
        failMode: 'permanent',
      },
    };

    const deps = {
      pool,
      dlq,
      publish: (runId2: string, event: Omit<TraceEvent, 'ts' | 'runId'>) =>
        publishTraceEvent(pub, runId2, event),
    };

    await deadLetterJob(deps, job, 'boom');
    await deadLetterJob(deps, job, 'boom');

    const jobs = await dlq.getJobs(['waiting', 'failed', 'delayed'], 0, -1, true);
    const mine = jobs.filter((dlqJob) => dlqJob.data.runId === runId);
    expect(mine).toHaveLength(1);
    expect(mine[0].id).toBe('dlq:same-original-job:dead');
  }, 20000);
});
