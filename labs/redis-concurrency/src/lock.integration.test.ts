import { setTimeout as sleep } from 'node:timers/promises';
import { releaseOwned } from './shared/release';
import { startLab } from './test-support/lab';

const shop = 'inventory';
const lockKey = (runId: string) => `rc:{${runId}}:lock:sync:${shop}`;
const fenceKey = (runId: string) => `rc:{${runId}}:fence:${shop}`;
const fencingCase = 'T7: rejects a paused writer after a newer fencing token was applied';

describe('Inventory sync across two API instances', () => {
  let lab: Awaited<ReturnType<typeof startLab>>;

  beforeAll(async () => {
    lab = await startLab({ labMode: true, syncLockMs: 1200, syncWorkMs: 350 });
  });
  afterEach(async () => { await lab.assertKeys(); });
  afterAll(async () => { await lab.close(); });

  async function sync(instance: 0 | 1, runId: string, pause = false) {
    const response = await lab.request(instance, `/runs/${runId}/shops/${shop}/sync`, {
      method: 'POST',
      headers: pause ? { 'X-Lab-Fail-Mode': 'pause-past-ttl' } : {},
    });
    const body = await response.json() as { owner: string; fence: string; status: string };
    return { ...body, http: response.status };
  }

  async function metrics(runId: string) {
    const response = await lab.request(1, `/runs/${runId}/metrics`, { method: 'GET' });
    expect(response.status).toBe(200);
    return response.json();
  }

  async function state(runId: string) {
    const result = await lab.db.query(
      'SELECT inventory_version, synced_by, last_fence FROM shop_sync_state WHERE run_id = $1 AND shop = $2',
      [runId, shop],
    );
    return result.rows[0];
  }

  // Observe actual Redis transitions, not an assumed start time for HTTP requests.
  async function waitForLock(runId: string, present: boolean) {
    const deadline = Date.now() + 5000;
    do {
      const value = await lab.redis.get(lockKey(runId));
      if ((value !== null) === present) return value;
      await sleep(10);
    } while (Date.now() < deadline);
    throw new Error(`Lock never became ${present ? 'present' : 'absent'}`);
  }

  it('T6: admits one of ten concurrent sync requests for the same shop', async () => {
    const runId = await lab.makeRun();
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) => sync(i % 2 ? 1 : 0, runId)),
    );
    const winners = responses.filter(r => r.http === 200 && r.status === 'applied');
    expect(winners).toHaveLength(1);
    expect(responses.filter(r => r.http === 409 && r.status === 'lock_busy')).toHaveLength(9);
    expect(await state(runId)).toEqual({
      inventory_version: 1, synced_by: winners[0].owner, last_fence: winners[0].fence,
    });
    const attempts = await lab.db.query(
      'SELECT owner, status, fence FROM sync_runs WHERE run_id = $1 AND shop = $2 AND finished_at IS NOT NULL',
      [runId, shop],
    );
    expect(attempts.rows).toHaveLength(10);
    for (const { owner, fence, status } of responses) {
      expect(attempts.rows).toContainEqual({ owner, fence, status });
    }
    expect(await lab.redis.get(lockKey(runId))).toBeNull();
    expect(await lab.redis.get(fenceKey(runId))).toBe('10');
    expect(await metrics(runId)).toMatchObject({
      lock_acquired: 1, lock_busy: 9, fence_rejected: 0, release_not_owner: 0,
    });
  });

  it(fencingCase, async () => {
    const runId = await lab.makeRun();
    await lab.record('rc-lock-fencing', runId, __filename, fencingCase, async () => {
      const paused = sync(0, runId, true);
      const firstValue = await waitForLock(runId, true);
      await waitForLock(runId, false);
      const b = await sync(1, runId);
      // B's own release completed while A was still sleeping.
      const afterB = await lab.redis.get(lockKey(runId));
      const running = await lab.db.query(
        "SELECT owner FROM sync_runs WHERE run_id = $1 AND status = 'running'", [runId],
      );
      const a = await paused;

      expect(b).toMatchObject({ http: 200, status: 'applied' });
      expect(a).toMatchObject({ http: 409, status: 'rejected_stale_fence' });
      expect(firstValue).toBe(`${a.owner}:${a.fence}`);
      expect(BigInt(b.fence)).toBeGreaterThan(BigInt(a.fence));
      expect(running.rows).toEqual([{ owner: a.owner }]);
      expect(afterB).toBeNull();
      expect(await lab.redis.get(lockKey(runId))).toBeNull();
      expect(await lab.redis.get(fenceKey(runId))).toBe(b.fence);
      const attempts = await lab.db.query(
        'SELECT owner, fence, status FROM sync_runs WHERE run_id = $1 AND shop = $2 ORDER BY fence',
        [runId, shop],
      );
      expect(attempts.rows).toEqual([
        { owner: a.owner, fence: a.fence, status: 'rejected_stale_fence' },
        { owner: b.owner, fence: b.fence, status: 'applied' },
      ]);
      expect(await state(runId)).toEqual({
        inventory_version: 1, synced_by: b.owner, last_fence: b.fence,
      });
      expect(await metrics(runId)).toMatchObject({
        lock_acquired: 2, lock_busy: 0, fence_rejected: 1, release_not_owner: 1,
      });
    });
  });

  it('T7b: a delayed duplicate unlock cannot delete the next live lease', async () => {
    const runId = await lab.makeRun();
    const a = await sync(0, runId);
    const next = sync(1, runId);
    const active = await waitForLock(runId, true);
    const stale = await releaseOwned(lab.redis, lockKey(runId), `${a.owner}:${a.fence}`);
    const after = await lab.redis.get(lockKey(runId));
    const b = await next;

    expect([a.http, b.http]).toEqual([200, 200]);
    expect(active).toBe(`${b.owner}:${b.fence}`);
    expect(stale).toBe(false);
    expect(after).toBe(active);
    expect(await lab.redis.get(lockKey(runId))).toBeNull();
    expect(await state(runId)).toEqual({
      inventory_version: 2, synced_by: b.owner, last_fence: b.fence,
    });
    expect(await metrics(runId)).toMatchObject({
      lock_acquired: 2, lock_busy: 0, fence_rejected: 0, release_not_owner: 0,
    });
  });
});
