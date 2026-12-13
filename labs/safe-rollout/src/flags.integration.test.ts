import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { capture, startHarness } from './test-support/harness';

const flagName = 'expiring_tokens';
const cacheMs = 200;
type Lab = Awaited<ReturnType<typeof startHarness>>;
type Api = Awaited<ReturnType<Lab['startApi']>>;

describe('Stable rollout across two API processes', () => {
  let lab: Lab;
  let a: Api, b: Api;
  beforeAll(async () => {
    lab = await startHarness();
    const env = { FLAG_CACHE_MS: String(cacheMs) };
    a = await lab.startApi(env);
    b = await lab.startApi(env);
  });
  afterAll(async () => { await lab?.stop(); });

  function flagPath(api: Api, runId: string) {
    return api.url + '/runs/' + runId + '/flags/' + flagName;
  }

  async function put(runId: string, percent: number, killed = false) {
    const response = await fetch(flagPath(a, runId), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ percent, killed, reason: killed ? 'pause' : 'ramp' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ percent, killed });
  }

  async function evaluate(api: Api, runId: string, shop: string, percent: number, killed = false) {
    const response = await fetch(flagPath(api, runId) + '/evaluate?shop=' + encodeURIComponent(shop));
    expect(response.status).toBe(200);
    const bucket = createHash('sha256').update(flagName + ':' + shop).digest().readUInt32BE() % 10_000;
    const on = !killed && bucket < percent * 100;
    expect(await response.json()).toEqual({ bucket, on });
    return on;
  }

  async function cohort(runId: string, shops: string[], percent: number) {
    await put(runId, percent);
    // The second API may still have the previous configuration.
    await delay(cacheMs);
    const active = new Set<string>();
    for (let i = 0; i < shops.length; i += 20) {
      await Promise.all(shops.slice(i, i + 20).map(async (shop, index) => {
        if (await evaluate(index % 2 ? b : a, runId, shop, percent)) active.add(shop);
      }));
    }
    return active;
  }

  async function verifyCounts(runId: string, shops: string[], on: number, off: number) {
    const metrics = await fetch(b.url + '/runs/' + runId + '/metrics');
    expect(metrics.status).toBe(200);
    expect(await metrics.json()).toMatchObject({ flag_on: on, flag_off: off });
    const { byShop } = await lab.stats(runId);
    expect(shops.every((shop) => byShop[shop].exchangeCalls === 0 && byShop[shop].refreshCalls === 0)).toBe(true);
  }

  it('T1 keeps the 10% cohort when rolling out to 25% of 1000 shops', async () => {
    const { runId, shops } = await lab.createRun(a, 1000);
    expect(shops).toHaveLength(1000);
    const ten = await cohort(runId, shops, 10);
    const quarter = await cohort(runId, shops, 25);
    expect(ten.size).toBeGreaterThanOrEqual(70);
    expect(ten.size).toBeLessThanOrEqual(130);
    expect(quarter.size).toBeGreaterThanOrEqual(200);
    expect(quarter.size).toBeLessThanOrEqual(300);
    expect([...ten].every((shop) => quarter.has(shop))).toBe(true);
    const sample = [...ten][0];
    for (const api of [a, b, a, b]) expect(await evaluate(api, runId, sample, 25)).toBe(true);
    const { rows } = await lab.pool.query('SELECT name, percent, killed FROM flags WHERE run_id = $1', [runId]);
    expect(rows).toEqual([{ name: flagName, percent: 25, killed: false }]);
    await verifyCounts(runId, shops, ten.size + quarter.size + 4, 2000 - ten.size - quarter.size);
  });

  const title = 'T2 propagates the kill switch across both instances within the cache bound';
  it(title, async () => {
    const { runId, shops } = await lab.createRun(a, 20);
    await put(runId, 100);
    const all = (killed: boolean) => Promise.all([a, b].flatMap((api) =>
      shops.map((shop) => evaluate(api, runId, shop, 100, killed))));
    expect(await all(false)).toEqual(Array(40).fill(true));
    await put(runId, 100, true);
    const start = performance.now();
    await delay(cacheMs);
    const after = await all(true);
    expect(performance.now() - start).toBeLessThanOrEqual(cacheMs + 500);
    expect(after).toEqual(Array(40).fill(false));
    const { rows } = await lab.pool.query(
      'SELECT name, old_percent, new_percent, killed, actor, reason FROM flag_audit WHERE run_id = $1 ORDER BY id',
      [runId],
    );
    expect(rows).toEqual([
      { name: flagName, old_percent: 0, new_percent: 100, killed: false, actor: 'operator', reason: 'ramp' },
      { name: flagName, old_percent: 100, new_percent: 100, killed: true, actor: 'operator', reason: 'pause' },
    ]);
    await verifyCounts(runId, shops, 40, 40);

    // A separate 20-shop replay shows both the increasing rollout and the kill switch.
    if (process.env.TRACE_EXPORT_DIR) {
      const replay = await lab.createRun(a, 20);
      const finish = await capture(lab.pool, replay.runId, 'sr-flag-rollout', 'src/flags.integration.test.ts', title);
      try {
        const ten = await cohort(replay.runId, replay.shops, 10);
        const quarter = await cohort(replay.runId, replay.shops, 25);
        expect([...ten].every((shop) => quarter.has(shop))).toBe(true);
        expect((await cohort(replay.runId, replay.shops, 100)).size).toBe(20);
        await put(replay.runId, 100, true);
        await delay(cacheMs);
        for (const shop of replay.shops) await evaluate(b, replay.runId, shop, 100, true);
      } finally {
        await finish();
      }
    }
  });

  it('rejects invalid inputs before changing flags, audit or counters', async () => {
    const { runId, shops } = await lab.createRun(a, 1);
    for (const percent of [-1, 101, 0.5, '25', null]) {
      const response = await fetch(flagPath(a, runId), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ percent, reason: 'invalid' }),
      });
      expect(response.status).toBe(400);
    }
    for (const query of ['', 'demo', 'a.myshopify.com.evil', 'a.myshopify.com&shop=b.myshopify.com']) {
      expect((await fetch(flagPath(a, runId) + '/evaluate?shop=' + query)).status).toBe(400);
    }
    expect((await lab.pool.query('SELECT * FROM flags WHERE run_id = $1', [runId])).rowCount).toBe(0);
    expect((await lab.pool.query('SELECT * FROM flag_audit WHERE run_id = $1', [runId])).rowCount).toBe(0);
    await verifyCounts(runId, shops, 0, 0);
  });
});
