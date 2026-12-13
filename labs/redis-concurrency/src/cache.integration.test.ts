import { setTimeout as sleep } from 'node:timers/promises';
import { startLab } from './test-support/lab';

const shop = 'demo.myshopify.com';
const cacheTtlMs = 30_000;
const base = (runId: string) => `/runs/${runId}/shops/${shop}`;
const key = (runId: string) => `rc:{${runId}}:summary:${shop}`;
const lock = (runId: string) => `rc:{${runId}}:rebuild:summary:${shop}`;

let lab: Awaited<ReturnType<typeof startLab>>;
beforeAll(async () => {
  lab = await startLab({ labMode: true, slowQueryMs: 500, cacheTtlMs });
});
afterEach(async () => { await lab?.assertKeys(); });
afterAll(async () => { await lab?.close(); });

async function metrics(runId: string) {
  const response = await lab.request(1, `/runs/${runId}/metrics`);
  expect(response.status).toBe(200);
  const counters = await response.json() as Record<string, number>;
  const { rows } = await lab.db.query('SELECT * FROM run_metrics WHERE run_id = $1', [runId]);
  expect(counters).toEqual(rows[0]);
  return counters;
}

async function assertState(runId: string, orderCount: number, totalCents: number) {
  const { rows } = await lab.db.query(
    `SELECT count(*)::int AS count, coalesce(sum(total_cents), 0)::int AS cents
       FROM shop_orders WHERE run_id = $1 AND shop = $2`,
    [runId, shop],
  );
  expect(rows).toEqual([{ count: orderCount, cents: totalCents }]);
  expect(JSON.parse((await lab.redis.get(key(runId))) ?? 'null')).toEqual({ shop, orderCount, totalCents });
  expect(await lab.redis.exists(lock(runId))).toBe(0);
}

const aside = 'T1 + T2: cache the initial read, invalidate after commit and rebuild the changed summary';
it(aside, async () => {
  const runId = await lab.makeRun();
  await lab.record('rc-cache-aside', runId, __filename, aside, async () => {
    const url = `${base(runId)}/summary`;
    const first = await lab.request(0, url);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ shop, orderCount: 0, totalCents: 0, source: 'db' });
    const ttl = await lab.redis.pttl(key(runId));
    expect(ttl).toBeGreaterThanOrEqual(cacheTtlMs);
    expect(ttl).toBeLessThanOrEqual(cacheTtlMs * 1.2);
    expect(await metrics(runId)).toMatchObject({ db_queries: 1, cache_miss: 1, cache_set: 1 });

    const second = await lab.request(1, url);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ shop, orderCount: 0, totalCents: 0, source: 'cache' });
    expect(await metrics(runId)).toMatchObject({ db_queries: 1, cache_hit: 1 });
    await assertState(runId, 0, 0);

    const write = await lab.request(1, `${base(runId)}/orders`, {
      method: 'POST', body: JSON.stringify({ totalCents: 450 }),
    });
    expect(write.status).toBe(201);
    expect(await write.json()).toMatchObject({ shop, totalCents: 450 });
    expect(await lab.redis.exists(key(runId))).toBe(0);
    const third = await lab.request(0, url);
    expect(third.status).toBe(200);
    expect(await third.json()).toEqual({ shop, orderCount: 1, totalCents: 450, source: 'db' });
    expect(await metrics(runId)).toMatchObject({ db_queries: 2, invalidated: 1, cache_set: 2 });
    await assertState(runId, 1, 450);
  });
});

async function coldRun() {
  const runId = await lab.makeRun();
  await lab.db.query(
    `INSERT INTO shop_orders (run_id, shop, total_cents)
       VALUES ($1, $2, 120), ($1, $2, 330), ($1, 'other.myshopify.com', 900)`,
    [runId, shop],
  );
  expect(await lab.redis.exists(key(runId))).toBe(0);
  return runId;
}

async function burst(runId: string, mode: 'naive' | 'lock', count = 50) {
  const responses = await Promise.all(Array.from({ length: count }, (_, i) =>
    lab.request(i % 2 ? 0 : 1, `${base(runId)}/summary?mode=${mode}`, { signal: AbortSignal.timeout(10_000) }),
  ));
  let dbResponses = 0;
  for (const response of responses) {
    expect(response.status).toBe(200);
    // Business data is identical. The API reports each request's actual source separately.
    const { source, ...summary } = await response.json() as { source: string; [field: string]: unknown };
    expect(summary).toEqual({ shop, orderCount: 2, totalCents: 450 });
    expect(['db', 'cache']).toContain(source);
    if (source === 'db') dbResponses++;
  }
  await assertState(runId, 2, 450);
  return dbResponses;
}

const naive = 'T3: naive misses stampede Postgres across two API instances';
it(naive, async () => {
  const runId = await coldRun();
  await lab.record('rc-stampede-naive', runId, __filename, naive, async () => {
    const dbResponses = await burst(runId, 'naive');
    const counters = await metrics(runId);
    console.log(`T3 db_queries=${counters.db_queries} cache_miss=${counters.cache_miss}`);
    expect(counters.db_queries).toBeGreaterThanOrEqual(40);
    expect(counters.db_queries).toBe(counters.cache_miss);
    expect(counters.db_queries).toBe(dbResponses);
    expect(counters.rebuild_lock_acquired).toBe(0);
  });
});

const locked = 'T4: one rebuild serves 50 simultaneous reads across two API instances';
it(locked, async () => {
  const runId = await coldRun();
  await lab.record('rc-stampede-lock', runId, __filename, locked, async () => {
    const dbResponses = await burst(runId, 'lock');
    const counters = await metrics(runId);
    expect(counters.db_queries).toBe(1);
    expect(counters.rebuild_wait).toBeGreaterThanOrEqual(1);
    expect(counters.rebuild_lock_acquired).toBe(1);
    expect(dbResponses).toBe(1);
  });
});

const crash = 'T5: after a crashed owner, a waiter rebuilds when the lease expires';
it(crash, async () => {
  const runId = await coldRun();
  await lab.record('rc-rebuild-crash', runId, __filename, crash, async () => {
    const first = lab.request(0, `${base(runId)}/summary`, {
      headers: { 'X-Lab-Fail-Mode': 'crash-rebuild' }, signal: AbortSignal.timeout(10_000),
    });
    // Synchronize on a real lease, not an assumed request order or arbitrary sleep.
    const deadline = performance.now() + 3000;
    let owner = await lab.redis.get(lock(runId));
    while (!owner && performance.now() < deadline) {
      await sleep(5);
      owner = await lab.redis.get(lock(runId));
    }
    expect(owner).toBeTruthy();
    const [failed, dbResponses] = await Promise.all([
      first.then(async (response) => ({
        status: response.status, owner: await lab.redis.get(lock(runId)),
        ttl: await lab.redis.pttl(lock(runId)), cached: await lab.redis.exists(key(runId)),
      })),
      burst(runId, 'lock', 19),
    ]);
    expect(failed).toMatchObject({ status: 500, owner, cached: 0 });
    expect(failed.ttl).toBeGreaterThan(0);
    expect(dbResponses).toBe(1);
    const counters = await metrics(runId);
    expect(counters).toMatchObject({ db_queries: 2, rebuild_lock_acquired: 2, cache_set: 1 });
    expect(counters.rebuild_wait).toBeGreaterThanOrEqual(1);
  });
});

it('times out with Retry-After without stealing an active rebuild lease', async () => {
  const runId = await coldRun();
  await lab.redis.set(lock(runId), 'other-owner', 'PX', 10_000, 'NX');
  const response = await lab.request(0, `${base(runId)}/summary`, { signal: AbortSignal.timeout(5000) });
  expect(response.status).toBe(503);
  expect(Number(response.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  expect(await lab.redis.get(lock(runId))).toBe('other-owner');
  expect(await lab.redis.exists(key(runId))).toBe(0);
  expect(await metrics(runId)).toMatchObject({ db_queries: 0, rebuild_wait: 1, cache_set: 0 });
});

it('rejects invalid mode and malformed or unsafe orders before touching shop state', async () => {
  const runId = await lab.makeRun();
  expect((await lab.request(0, `${base(runId)}/summary?mode=unknown`)).status).toBe(400);
  for (const failMode of ['', 'pause-past-ttl', 'unknown']) {
    const response = await lab.request(0, `${base(runId)}/summary`, {
      headers: { 'X-Lab-Fail-Mode': failMode },
    });
    expect(response.status).toBe(400);
  }
  for (const totalCents of [0, -1, 1.2, '10', Number.MAX_SAFE_INTEGER + 1, undefined]) {
    const response = await lab.request(1, `${base(runId)}/orders`, {
      method: 'POST', body: JSON.stringify({ totalCents }),
    });
    expect(response.status).toBe(400);
  }
  expect((await lab.db.query('SELECT 1 FROM shop_orders WHERE run_id = $1', [runId])).rowCount).toBe(0);
  expect(await lab.redis.exists(key(runId))).toBe(0);
  expect(await metrics(runId)).toMatchObject({ db_queries: 0, invalidated: 0 });
});

it('rejects crash-rebuild with HTTP 400 when lab mode is disabled', async () => {
  const disabled = await startLab({ labMode: false });
  try {
    const runId = await disabled.makeRun();
    const response = await disabled.request(1, `${base(runId)}/summary`, {
      headers: { 'X-Lab-Fail-Mode': 'crash-rebuild' },
    });
    expect(response.status).toBe(400);
    expect(await disabled.redis.exists(key(runId), lock(runId))).toBe(0);
    const counters = await disabled.request(0, `/runs/${runId}/metrics`);
    expect(counters.status).toBe(200);
    expect(await counters.json()).toMatchObject({ db_queries: 0, cache_miss: 0, rebuild_lock_acquired: 0 });
    await disabled.assertKeys();
  } finally {
    await disabled.close();
  }
});
