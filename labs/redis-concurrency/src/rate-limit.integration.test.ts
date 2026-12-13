import { setTimeout as delay } from 'node:timers/promises';
import { startLab } from './test-support/lab';

describe('Redis token bucket across two API processes', () => {
  let lab: Awaited<ReturnType<typeof startLab>>;

  beforeAll(async () => {
    lab = await startLab({ bucketCapacity: 10, bucketRefillPerSec: 5 });
    // Establish both connection pools before measuring bursts (one new token per 200 ms).
    await Promise.all(Array.from({ length: 15 }, async (_, i) => {
      const res = await lab.request(i % 2 === 0 ? 0 : 1, '/health');
      expect(res.status).toBe(200);
      await res.json();
    }));
  });
  afterEach(async () => { await lab?.assertKeys(); });
  afterAll(async () => { await lab?.close(); });

  async function burst(runId: string, shop: string, count: number) {
    const path = `/runs/${runId}/shops/${shop}/admin-calls`;
    const statuses = await Promise.all(Array.from({ length: count }, async (_, i) => {
      const res = await lab.request(i % 2 === 0 ? 0 : 1, path, { method: 'POST' });
      expect([200, 429]).toContain(res.status);
      expect(await res.json()).toEqual({ shop, allowed: res.status === 200 });
      if (res.status === 429) expect(res.headers.get('retry-after')).toMatch(/^[1-9]\d*$/);
      return res.status;
    }));
    return statuses.filter((status) => status === 200).length;
  }

  async function checkCounts(runId: string, allowed: number, limited: number) {
    const expected = { rate_allowed: allowed, rate_limited: limited };
    const { rows } = await lab.db.query(
      'SELECT rate_allowed, rate_limited FROM run_metrics WHERE run_id = $1',
      [runId],
    );
    expect(rows).toEqual([expected]);
    const metrics = await lab.request(1, `/runs/${runId}/metrics`);
    expect(metrics.status).toBe(200);
    expect(await metrics.json()).toMatchObject(expected);
  }

  async function checkDrained(runId: string, shop: string) {
    const key = `rc:{${runId}}:bucket:${shop}`;
    const state = await lab.redis.hgetall(key);
    expect(Number(state.ts)).toBeGreaterThan(0);
    expect(Number(state.tokens)).toBeGreaterThanOrEqual(0);
    expect(Number(state.tokens)).toBeLessThan(1);
    expect(await lab.redis.pttl(key)).toBeGreaterThan(0);
  }

  const title = 'T8 shares a capped token bucket and refills five tokens per second';
  it(title, async () => {
    const runId = await lab.makeRun();
    const shop = 'test-shop';

    // Only (a) belongs in the example trace. All three phases use the same hash.
    await lab.record('rc-token-bucket', runId, __filename, title, async () => {
      expect(await burst(runId, shop, 15)).toBe(10);
      await checkDrained(runId, shop);
      await checkCounts(runId, 10, 5);
    });

    await delay(3000);
    expect(await burst(runId, shop, 15)).toBe(10);
    await delay(1000);
    const allowed = await burst(runId, shop, 10);
    expect(allowed).toBeGreaterThanOrEqual(5);
    expect(allowed).toBeLessThanOrEqual(6);
    await checkDrained(runId, shop);
    await checkCounts(runId, 20 + allowed, 20 - allowed);
  });

  it('keeps separate buckets for different shops in the same run', async () => {
    const runId = await lab.makeRun();
    const shops = ['shop-a', 'shop-b'];
    for (const shop of shops) {
      expect(await burst(runId, shop, 10)).toBe(10);
      await checkDrained(runId, shop);
    }
    await checkCounts(runId, 20, 0);
  });
});
