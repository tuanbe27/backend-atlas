import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import request from 'supertest';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { runMigrations } from '../shared/migrate';
import { cleanupExpiredRuns } from '../shared/cleanup';
import { ORDERS_DLQ, OrderJobData, redisConnection } from '../shared/queue';
import { AppModule } from './app.module';

describe('demo safety (integration)', () => {
  let pg: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let databaseUrl: string;
  let redisUrl: string;
  let pool: Pool;
  let dlq: Queue<OrderJobData>;
  let pub: Redis;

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
    dlq = new Queue<OrderJobData>(ORDERS_DLQ, {
      connection: redisConnection(redisUrl),
    });
    pub = new Redis(redisUrl);
  }, 120000);

  afterAll(async () => {
    pub.disconnect();
    await dlq.close();
    await pool.end();
    await redis.stop();
    await pg.stop();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM runs');
  });

  async function makeApp(env: Record<string, string>): Promise<INestApplication> {
    process.env.DATABASE_URL = databaseUrl;
    process.env.REDIS_URL = redisUrl;
    for (const [key, value] of Object.entries(env)) {
      process.env[key] = value;
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    return app;
  }

  it('returns 429 when exceeding the per-run order limit', async () => {
    const app = await makeApp({ MAX_ORDERS_PER_RUN: '2' });
    try {
      const createRun = await request(app.getHttpServer()).post('/runs').expect(201);
      const runId = createRun.body.runId;

      await request(app.getHttpServer())
        .post(`/runs/${runId}/orders`)
        .send({ orderId: 'o1' })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/runs/${runId}/orders`)
        .send({ orderId: 'o2' })
        .expect(201);

      const res = await request(app.getHttpServer())
        .post(`/runs/${runId}/orders`)
        .send({ orderId: 'o3' })
        .expect(429);
      expect(res.body.message).toBe('Too many orders in run');
    } finally {
      await app.close();
    }
  });

  it('returns 429 when exceeding the active run limit', async () => {
    const app = await makeApp({ MAX_ACTIVE_RUNS: '1' });
    try {
      await request(app.getHttpServer()).post('/runs').expect(201);
      const res = await request(app.getHttpServer()).post('/runs').expect(429);
      expect(res.body.message).toBe('Too many active runs');
    } finally {
      await app.close();
    }
  });

  it('caps a run at the order limit when 30 orders are sent concurrently', async () => {
    const app = await makeApp({ MAX_ORDERS_PER_RUN: '20' });
    try {
      const runId = randomUUID();
      await pool.query(
        "INSERT INTO runs (id, expires_at) VALUES ($1, now() + interval '1 hour')",
        [runId],
      );

      const responses = await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          request(app.getHttpServer())
            .post(`/runs/${runId}/orders`)
            .send({ orderId: `concurrent-${i}` }),
        ),
      );

      expect(responses.filter((r) => r.status === 201)).toHaveLength(20);
      expect(responses.filter((r) => r.status === 429)).toHaveLength(10);

      const { rows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM orders WHERE run_id = $1',
        [runId],
      );
      expect(rows[0].n).toBe(20);
    } finally {
      await app.close();
    }
  }, 30000);

  it('caps active runs when 30 runs are created concurrently', async () => {
    const app = await makeApp({ MAX_ACTIVE_RUNS: '10' });
    try {
      const responses = await Promise.all(
        Array.from({ length: 30 }, () => request(app.getHttpServer()).post('/runs')),
      );

      expect(responses.filter((r) => r.status === 201)).toHaveLength(10);
      expect(responses.filter((r) => r.status === 429)).toHaveLength(20);

      const { rows } = await pool.query(
        'SELECT COUNT(*)::int AS n FROM runs WHERE expires_at > now()',
      );
      expect(rows[0].n).toBe(10);
    } finally {
      await app.close();
    }
  }, 30000);

  it('returns 503 on write endpoints when the kill switch is on', async () => {
    const app = await makeApp({ LIVE_LAB_ENABLED: 'false' });
    try {
      const res = await request(app.getHttpServer()).post('/runs').expect(503);
      expect(res.body.message).toBe('Live lab is disabled');
    } finally {
      await app.close();
    }
  });

  it('cleanup deletes expired runs and their DLQ jobs', async () => {
    const runId = randomUUID();
    const client = await pool.connect();
    try {
      await client.query(
        "INSERT INTO runs (id, expires_at) VALUES ($1, now() - interval '1 hour')",
        [runId],
      );
      await client.query(
        "INSERT INTO orders (run_id, order_id, status) VALUES ($1, 'o1', 'queued')",
        [runId],
      );
      await client.query(
        "INSERT INTO order_effects (run_id, order_id, job_id) VALUES ($1, 'o1', 'j1')",
        [runId],
      );
    } finally {
      client.release();
    }

    await dlq.add('dead-letter', {
      runId,
      orderId: 'o1',
      correlationId: randomUUID(),
      failMode: 'permanent',
      error: 'boom',
    });

    const result = await cleanupExpiredRuns(pool, dlq);
    expect(result.runs).toBe(1);
    expect(result.dlqJobs).toBe(1);

    const { rows } = await pool.query(
      'SELECT COUNT(*)::int AS n FROM runs WHERE id = $1',
      [runId],
    );
    expect(rows[0].n).toBe(0);
  });
});
