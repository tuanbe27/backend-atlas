import { randomBytes } from 'node:crypto';
import { get } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Redis from 'ioredis';
import { Client } from 'pg';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Network, StartedNetwork, Wait } from 'testcontainers';

const before = process.env.LAB17_BEFORE === '1';
const fixture = (path: string) => resolve(__dirname, '..', path);
const sql = async (path: string) => (await import('node:fs/promises')).readFile(fixture('sql/' + path), 'utf8');
const cleanups: Array<() => unknown> = [];
const limits = { memory: 384 / 1024, cpu: 1 };
const record = (id: string, fields: object) => console.log('OBSERVED ' + JSON.stringify({ id, ...fields }));

function isolate<T extends {
  PortBindings?: Record<string, { HostPort: string; HostIp?: string }[]>;
  PidsLimit?: number;
  LogConfig?: { Type: string; Config: Record<string, string> };
}>(options: T) {
  options.PidsLimit = 128;
  options.LogConfig = { Type: 'json-file', Config: { 'max-size': '1m', 'max-file': '2' } };
  for (const bindings of Object.values(options.PortBindings ?? {})) {
    for (const binding of bindings) binding.HostIp = '127.0.0.1';
  }
}

class LabContainer extends GenericContainer {
  protected override async beforeContainerCreated() {
    isolate(this.hostConfig);
  }
}

class LabPostgres extends PostgreSqlContainer {
  protected override async beforeContainerCreated() {
    isolate(this.hostConfig);
  }
}

afterEach(async () => {
  const errors: unknown[] = [];
  for (const stop of cleanups.splice(0).reverse()) {
    try { await stop(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'fixture cleanup');
});

async function redisFixture(config: string) {
  const container = await new LabContainer('redis:7-alpine')
    .withResourcesQuota(limits)
    .withExposedPorts(6379)
    .withCopyFilesToContainer([{ source: fixture('redis/' + config + '.conf'), target: '/lab.conf' }])
    .withCommand(['redis-server', '/lab.conf']).withWaitStrategy(Wait.forHealthCheck())
    .withHealthCheck({
      test: ['CMD', 'redis-cli', 'ping'], interval: 250, timeout: 1000, retries: 24, startPeriod: 0,
    }).start();
  cleanups.push(() => container.stop());
  const connect = async (current = container) => {
    const redis = new Redis({
      host: current.getHost(), port: current.getMappedPort(6379),
      lazyConnect: true, retryStrategy: () => null,
    });
    cleanups.push(() => redis.disconnect());
    await redis.connect();
    return redis;
  };
  return { container, connect };
}

async function boundMemory(redis: Redis) {
  const used = /(?:^|\n)used_memory:(\d+)/.exec(await redis.info('memory'));
  if (!used) throw Error('used_memory missing');
  await redis.config('SET', 'maxmemory', String(Number(used[1]) + 256 * 1024));
}

const payload = randomBytes(8192).toString('hex');

async function fill(redis: Redis, prefix: string, ttl?: number) {
  let acknowledged = 0;
  let failure = '';
  for (let i = 0; i < 120; i++) {
    try {
      if (ttl) await redis.set(prefix + i, payload, 'EX', ttl);
      else await redis.set(prefix + i, payload);
      acknowledged++;
    } catch (error) {
      failure = (error as Error).message;
      if (!failure.startsWith('OOM ')) throw error;
      break;
    }
  }
  return { acknowledged, failure, keys: await redis.dbsize() };
}

async function pgFixture() {
  const postgres = await new LabPostgres('postgres:16-alpine')
    .withResourcesQuota(limits).start();
  cleanups.push(() => postgres.stop());
  const connect = async () => {
    const client = new Client({ connectionString: postgres.getConnectionUri() });
    await client.connect();
    cleanups.push(() => client.end());
    return client;
  };
  return { connect };
}

async function eventually<T>(read: () => Promise<T>, predicate: (value: T) => boolean) {
  const cutoff = Date.now() + 8000;
  let value = await read();
  while (!predicate(value) && Date.now() < cutoff) {
    await delay(25);
    value = await read();
  }
  return value;
}

type OriginRecord = { route: string; method: string; port: number };

async function proxyFixture(config: string) {
  const network: StartedNetwork = await new Network().start();
  cleanups.push(() => network.stop());
  const origin = await new LabContainer('node:24-alpine')
    .withResourcesQuota(limits)
    .withNetwork(network).withNetworkAliases('ops-origin').withExposedPorts(8082)
    .withCopyFilesToContainer([{ source: fixture('dist/src/upstream.js'), target: '/upstream.js' }])
    .withCommand(['node', '/upstream.js'])
    .withWaitStrategy(Wait.forHttp('/health', 8082)).start();
  cleanups.push(() => origin.stop());
  const nginx = await new LabContainer('nginx:1.27-alpine')
    .withResourcesQuota(limits)
    .withNetwork(network).withExposedPorts(8080)
    .withCopyFilesToContainer([{ source: fixture('nginx/' + config + '.conf'), target: '/etc/nginx/nginx.conf' }])
    .withWaitStrategy(Wait.forListeningPorts()).start();
  cleanups.push(() => nginx.stop());
  const url = 'http://' + nginx.getHost() + ':' + nginx.getMappedPort(8080);
  const stats = async (): Promise<OriginRecord[]> => {
    const statUrl = 'http://' + origin.getHost() + ':' + origin.getMappedPort(8082) + '/stats';
    return (await fetch(statUrl)).json() as Promise<OriginRecord[]>;
  };
  return { url, stats };
}

function readStream(url: string) {
  return new Promise<{ body: string; complete: boolean }>((resolve, reject) => {
    const request = get(url, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('error', () => { /* close reports interrupted response */ });
      res.on('close', () => resolve({ body, complete: res.complete }));
    });
    request.setTimeout(7000, () => request.destroy(new Error('stream fixture timeout')));
    request.on('error', reject);
  });
}

test('O1: Redis noeviction surfaces write OOM and preserves existing reads', async () => {
  const redis = await (await redisFixture('noeviction')).connect();
  await boundMemory(redis);
  const fillResult = await fill(redis, 'keep:');
  const preserved = (await redis.get('keep:0')) === payload;
  // Simulate the caller's legacy catch-all versus preserving a meaningful capacity signal.
  const applicationOutcome = before ? 'cache-miss' : fillResult.failure.startsWith('OOM ') ? 'write-capacity' : 'written';
  record('O1', { ...fillResult, preserved, applicationOutcome });
  expect(fillResult.failure).toMatch(/^OOM command not allowed/i);
  expect(fillResult.acknowledged).toBeGreaterThan(0);
  expect(preserved).toBe(true);
  expect(applicationOutcome).toBe('write-capacity');
});

test('O2: volatile-lru cannot evict non-TTL keys; allkeys-lru retains new writes', async () => {
  const volatile = await (await redisFixture('volatile-lru')).connect();
  await boundMemory(volatile);
  const refused = await fill(volatile, 'non-ttl:');
  const acceptedRedis = await (await redisFixture(before ? 'volatile-lru' : 'allkeys-lru')).connect();
  await boundMemory(acceptedRedis);
  const accepted = await fill(acceptedRedis, 'non-ttl:');
  // Check the final insertion separately rather than predicting LRU's approximate victim.
  const insert = await acceptedRedis.set('newest', payload).catch((error: Error) => error.message);
  const newReadable = (await acceptedRedis.get('newest')) === payload;
  const remainingKeys = await acceptedRedis.dbsize();
  record('O2', { refused, accepted, insert, newReadable, remainingKeys });
  expect(refused.failure).toMatch(/^OOM /);
  expect(accepted.failure).toBe('');
  expect(accepted.acknowledged).toBeGreaterThan(refused.acknowledged);
  expect(newReadable).toBe(true);
  expect(remainingKeys).toBeGreaterThan(0);
  expect(remainingKeys).toBeLessThan(accepted.acknowledged + 1);
});

test('O3: restart discards volatile keys and reloads acknowledged synced AOF writes', async () => {
  async function restarted(file: string) {
    const { container, connect } = await redisFixture(file);
    const original = await connect();
    await original.set('kept', 'sample');
    if (file === 'persistent') {
      const [local] = await original.call('WAITAOF', 1, 0, 5000) as [number, number];
      expect(local).toBe(1);
    }
    original.disconnect();
    await container.restart({ timeout: 3000 });
    return (await connect()).get('kept');
  }
  const without = await restarted('volatile-only');
  const withAof = await restarted(before ? 'volatile-only' : 'persistent');
  record('O3', { without, withAof });
  expect(without).toBeNull();
  expect(withAof).toBe('sample');
});

test('O4: statement_timeout cancels an active query; idle timeout releases locks', async () => {
  const { connect } = await pgFixture();
  const holder = await connect();
  const observer = await connect();
  let disconnected = '';
  holder.on('error', (e: Error & { code?: string }) => { disconnected = e.code || disconnected || e.message; });
  if (!before) await holder.query(await sql('timeouts.sql'));
  let statement = 'completed';
  try { await holder.query('SELECT pg_sleep(0.75)'); } catch (e) { statement = (e as { code: string }).code; }
  await holder.query('BEGIN');
  await holder.query('SELECT pg_advisory_xact_lock(991)');
  const lock = async () => (await observer.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_xact_lock(991) AS acquired'
  )).rows[0].acquired;
  const lockReleased = before ? await lock() : await eventually(lock, Boolean);
  if (!before) await eventually(async () => disconnected, Boolean);
  record('O4', { statement, disconnected, lockReleased });
  expect(statement).toBe('57014');
  expect(disconnected).toBe('25P03');
  expect(lockReleased).toBe(true);
});

test('O5: identical ORDER BY spills with tiny work_mem and fits with greater work_mem', async () => {
  const { connect } = await pgFixture();
  const pg = await connect();
  await pg.query('SET max_parallel_workers_per_gather = 0');
  await pg.query('CREATE TABLE lab_sort AS SELECT i, repeat(md5(i::text), 4) AS v FROM generate_series(1, 200000) AS i');
  async function method() {
    const result = await pg.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM lab_sort ORDER BY v');
    const plan = result.rows[0]['QUERY PLAN'][0].Plan;
    return { method: plan['Sort Method'], space: plan['Sort Space Type'], rows: plan['Actual Rows'] };
  }
  await pg.query("SET work_mem = '64kB'");
  const small = await method();
  if (!before) await pg.query(await sql('work-mem.sql'));
  const large = await method();
  record('O5', { small, large });
  expect(small).toEqual({ method: 'external merge', space: 'Disk', rows: 200000 });
  expect(large).toEqual({ method: 'quicksort', space: 'Memory', rows: small.rows });
});

test('O6: VACUUM recycles dead tuples without shrinking the file in this fixture', async () => {
  const { connect } = await pgFixture();
  const pg = await connect();
  await pg.query('CREATE TABLE lab_churn(i int, v text) WITH (autovacuum_enabled = false)');
  await pg.query("INSERT INTO lab_churn SELECT i, repeat('a', 256) FROM generate_series(1, 12000) AS i");
  async function stat() {
    await pg.query('SELECT pg_stat_clear_snapshot()');
    const result = await pg.query('SELECT n_dead_tup::int AS dead, pg_relation_size(relid)::int AS bytes FROM pg_stat_user_tables WHERE relname = $1', ['lab_churn']);
    return result.rows[0] as { dead: number; bytes: number };
  }
  const initial = await stat();
  await pg.query("UPDATE lab_churn SET v = repeat('b', 256)");
  await pg.query('SELECT pg_stat_force_next_flush()');
  const updated = await eventually(stat, current => current.dead > initial.dead);
  if (!before) await pg.query(await sql('vacuum.sql'));
  const maintained = await stat();
  record('O6', { initial, updated, maintained });
  expect(updated.dead).toBeGreaterThan(initial.dead);
  expect(updated.bytes).toBeGreaterThan(initial.bytes);
  expect(maintained.dead).toBeLessThan(updated.dead);
  expect(maintained.bytes).toBe(updated.bytes);
});

test('O7: Nginx cuts a silent stream, and rejects oversize bodies before upstream', async () => {
  const { url, stats } = await proxyFixture('streams');
  const short = await readStream(url + '/short/stream');
  const contender = before ? '/short/' : '/steady/';
  const steady = await readStream(url + contender + 'stream');
  const oversized = await fetch(url + contender + 'upload', { method: 'POST', body: 'x'.repeat(2048) });
  await oversized.arrayBuffer();
  const arrivals = (await stats()).filter(item => item.route === '/upload').length;
  record('O7', { short, steady, oversized: oversized.status, arrivals });
  expect(short.body).toContain('data: one');
  expect(short.body).not.toContain('data: two');
  expect(short.complete).toBe(false);
  expect(steady.body).toContain('data: two');
  expect(steady.complete).toBe(true);
  expect(oversized.status).toBe(413);
  expect(arrivals).toBe(0);
});

test('O8: Nginx retries interrupted GET but default policy avoids a second fake order write', async () => {
  const { url, stats } = await proxyFixture('upstream-retry');
  const read = await fetch(url + '/read');
  await read.arrayBuffer();
  const order = async (route: string) => {
    const response = await fetch(url + route, { method: 'POST', body: 'synthetic-order' });
    await response.arrayBuffer();
    return response.status;
  };
  // In the red profile, assess the permissive path itself against the wanted invariant.
  const permissive = await order('/permissive-order');
  const chosen = before ? '/permissive-order' : '/default-order';
  const status = before ? permissive : await order(chosen);
  const observed = await stats();
  const visits = (route: string) => observed.filter(item => item.route === route).map(item => item.port);
  const readPorts = visits('/read');
  const permissivePorts = visits('/permissive-order');
  const chosenPorts = visits(chosen);
  record('O8', { read: read.status, readPorts, permissive, permissivePorts, status, chosenPorts });
  expect(read.status).toBe(200);
  expect(readPorts).toEqual([8081, 8082]);
  expect(permissive).toBe(200);
  expect(permissivePorts).toEqual([8083, 8082]);
  expect(chosenPorts).toEqual([8085]);
  // No HTTP success after losing the response; reconcile with an idempotency contract instead.
  expect(status).toBe(502);
});
