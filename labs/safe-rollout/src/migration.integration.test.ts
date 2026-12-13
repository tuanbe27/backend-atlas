import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { decrypt } from './shared/crypto';
import { capture, startHarness } from './test-support/harness';

type Lab = Awaited<ReturnType<typeof startHarness>>;
type Api = Awaited<ReturnType<Lab['startApi']>>;
const migration = '/migrations/expiring-tokens';
const bug = { LAB_BUG: 'verify-wrong-header', ROLLBACK_MIN_FAILURES: '3' };
const canary = 'T8: exchange and verify exactly the shops inside the 25% canary';
const recovery = 'T10: recover the T9 batch with the flag killed, then resume the other 17 shops';

describe('Expiring offline token rollout', () => {
  let lab: Lab, api: Api;
  beforeAll(async () => {
    lab = await startHarness();
    api = await lab.startApi({ LEGACY_RETAIN_MS: '1000' });
  });
  afterAll(async () => { await lab?.stop(); });

  async function request(instance: Api, id: string, path: string, body?: object, status = 200) {
    const res = await fetch(instance.url + '/runs/' + id + path, {
      method: path.startsWith('/flags/') ? 'PUT' : path === '/metrics' ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(status);
    return res.json() as Promise<Record<string, unknown>>;
  }
  const flag = (instance: Api, id: string, percent: number, killed = false) =>
    request(instance, id, '/flags/expiring_tokens', { percent, killed, reason: killed ? 'pause' : 'rollout' });
  const run = (instance: Api, id: string, batchSize = 20) =>
    request(instance, id, migration + '/run', { batchSize });
  const metrics = (id: string) => request(api, id, '/metrics');
  const tokens = async (id: string) => (await lab.pool.query(
    'SELECT * FROM shop_tokens WHERE run_id=$1 ORDER BY shop', [id],
  )).rows;
  const attempts = async (id: string) => (await lab.pool.query(
    'SELECT shop, outcome FROM migration_attempts WHERE run_id=$1 ORDER BY id', [id],
  )).rows;
  async function admin(id: string, shop: string, ciphertext: Buffer) {
    const key = Buffer.from(lab.env.TOKEN_ENC_KEY!, 'base64');
    const res = await fetch(lab.fakeUrl + '/admin/api/graphql.json', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lab-run-id': id, 'x-lab-shop': shop,
        'x-shopify-access-token': decrypt(ciphertext, key) },
      body: JSON.stringify({ query: '{ shop { name } }' }),
    });
    await res.arrayBuffer();
    return res.status;
  }

  it(canary, async () => {
    const { runId, shops } = await lab.createRun(api, 20);
    const finish = await capture(lab.pool, runId, 'sr-canary', 'src/migration.integration.test.ts', canary);
    try {
      const before = await tokens(runId);
      const chosen = shops.filter(shop =>
        createHash('sha256').update('expiring_tokens:' + shop).digest().readUInt32BE() % 10000 < 2500);
      expect(chosen.length).toBeGreaterThan(0);
      expect(chosen.length).toBeLessThan(20);
      await flag(api, runId, 25);
      expect(await run(api, runId)).toMatchObject({ migrated: chosen.length, skipped: 20 - chosen.length, failed: 0 });
      const rows = await tokens(runId);
      const { byShop } = await lab.stats(runId);
      expect(rows).toHaveLength(20);
      for (const [i, row] of rows.entries()) {
        expect(row.legacy_token_enc?.equals(before[i].legacy_token_enc)).toBe(true);
        if (chosen.includes(row.shop)) {
          expect(row).toMatchObject({ kind: 'expiring', status: 'active', legacy_delete_after: expect.any(Date) });
          expect(await admin(runId, row.shop, before[i].legacy_token_enc)).toBe(401);
          expect(await admin(runId, row.shop, row.access_token_enc)).toBe(200);
          expect(byShop[row.shop]).toMatchObject({ exchangeCalls: 1, replays: 0 });
        } else {
          expect(row).toEqual(before[i]);
          expect(byShop[row.shop].exchangeCalls).toBe(0);
        }
      }
      const skipped = (await attempts(runId)).filter(r => r.outcome === 'skipped_not_in_rollout');
      expect(skipped.map(r => r.shop)).toEqual(shops.filter(s => !chosen.includes(s)).sort());
      expect(await metrics(runId)).toMatchObject({ migrated: chosen.length, verify_failed: 0, auto_rollbacks: 0 });
    } finally {
      await finish();
    }
  });

  async function rollBack(instance: Api, runId: string) {
    await flag(instance, runId, 100);
    expect(await run(instance, runId)).toMatchObject({ failed: 3, migrated: 0, verifyFailed: 3, halted: true });
  }

  it('T9: stop after three failed verifications, atomically kill the flag and audit the decision', async () => {
    const broken = await lab.startApi(bug);
    const { runId, shops } = await lab.createRun(broken, 20);
    await rollBack(broken, runId);
    const audit = await lab.pool.query(
      'SELECT actor, old_percent, new_percent, killed, reason FROM flag_audit WHERE run_id=$1 ORDER BY id', [runId],
    );
    expect(audit.rows).toMatchObject([
      { actor: 'operator', old_percent: 0, new_percent: 100, killed: false },
      { actor: 'auto-rollback', old_percent: 100, new_percent: 0, killed: true, reason: expect.stringContaining('3/3') },
    ]);
    expect((await lab.pool.query('SELECT percent,killed FROM flags WHERE run_id=$1', [runId])).rows)
      .toEqual([{ percent: 0, killed: true }]);
    const first = [...shops].sort().slice(0, 3);
    const states = await tokens(runId);
    const stats = await lab.stats(runId);
    const history = await attempts(runId);
    for (const row of states) {
      const failed = first.includes(row.shop);
      expect(row.status).toBe(failed ? 'migration_failed' : 'active');
      expect(row.kind).toBe('legacy');
      expect(history.filter(r => r.shop === row.shop).map(r => r.outcome))
        .toEqual(failed ? ['exchanged', 'verify_failed', 'replayed', 'failed'] : []);
      expect(stats.byShop[row.shop]).toMatchObject({ exchangeCalls: failed ? 1 : 0, replays: failed ? 1 : 0 });
    }
    expect(await run(broken, runId)).toMatchObject({ migrated: 0, failed: 0, halted: true });
    expect((await attempts(runId)).at(-1)?.outcome).toBe('halted');
    expect(await lab.stats(runId)).toEqual(stats);
    expect(await metrics(runId)).toMatchObject({
      migrated: 0, verify_failed: 3, migration_failed: 3, replayed: 3, auto_rollbacks: 1, halted: 1,
    });
    await broken.stop();
  });

  it('T9b: re-read the flag between shops after an operator kills a running batch', async () => {
    const operator = await lab.startApi();
    const { runId, shops } = await lab.createRun(api, 4);
    await flag(api, runId, 100);
    // Hold the first shop at its verified counter. This gives the second API
    // a deterministic point to flip the flag, without racing a sleep.
    const blocker = await lab.pool.connect();
    let running: ReturnType<typeof run>;
    try {
      await blocker.query('BEGIN');
      const { rows: [lock] } = await blocker.query(
        'SELECT pg_backend_pid() AS pid FROM run_metrics WHERE run_id=$1 FOR UPDATE', [runId],
      );
      running = run(api, runId, 4);
      const deadline = Date.now() + 5000;
      for (;;) {
        const blocked = await lab.pool.query(
          'SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [lock.pid],
        );
        if (blocked.rowCount) break;
        if (Date.now() > deadline) throw new Error('migration did not reach the first verified counter');
        await sleep(10);
      }
      await request(operator, runId, migration + '/run', { batchSize: 4 }, 409);
      await flag(operator, runId, 0, true);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    expect(await running).toMatchObject({ migrated: 1, halted: true });
    expect((await attempts(runId)).map(r => r.outcome)).toEqual(['exchanged', 'verified', 'halted']);
    expect(await metrics(runId)).toMatchObject({ migrated: 1, halted: 1, auto_rollbacks: 0 });
    const { byShop } = await lab.stats(runId);
    expect(shops.sort().map(s => byShop[s].exchangeCalls)).toEqual([1, 0, 0, 0]);
    await operator.stop();
  });

  it(recovery, async () => {
    const broken = await lab.startApi(bug);
    const { runId, shops } = await lab.createRun(broken, 20);
    const finish = await capture(lab.pool, runId, 'sr-auto-rollback', 'src/migration.integration.test.ts', recovery);
    try {
      await rollBack(broken, runId);
      expect((await run(broken, runId)).halted).toBe(true);
      await broken.stop();
      const fixed = await lab.startApi({ LAB_BUG: '' });
      const failed = (await tokens(runId)).filter(r => r.status === 'migration_failed');
      expect(failed).toHaveLength(3);
      expect(failed.every(row => row.legacy_token_enc && !row.legacy_delete_after)).toBe(true);
      expect(await request(fixed, runId, migration + '/retry-failed')).toMatchObject({ migrated: 3, failed: 0 });
      const rescued = (await tokens(runId)).filter(r => r.kind === 'expiring');
      expect(rescued.map(r => r.shop)).toEqual(failed.map(r => r.shop));
      const stats = await lab.stats(runId);
      for (const [i, row] of rescued.entries()) {
        expect(row.status).toBe('active');
        expect(row.access_token_enc.equals(failed[i].access_token_enc)).toBe(true);
        expect(stats.byShop[row.shop]).toMatchObject({ exchangeCalls: 1, replays: 1 });
      }
      await flag(fixed, runId, 100);
      expect(await run(fixed, runId)).toMatchObject({ migrated: 17, failed: 0, halted: false });
      expect((await tokens(runId)).filter(r => r.status === 'active' && r.kind === 'expiring')).toHaveLength(20);
      const { byShop } = await lab.stats(runId);
      expect(shops.every(s => byShop[s].exchangeCalls === 1)).toBe(true);
      expect(await metrics(runId)).toMatchObject({ migrated: 20, replayed: 3, auto_rollbacks: 1 });
      await fixed.stop();
    } finally {
      await finish();
    }
  });

  it('T10b: a lost access ciphertext is recoverable only with the retained legacy subject', async () => {
    const broken = await lab.startApi(bug);
    const { runId, shops: [shop] } = await lab.createRun(broken, 1);
    await flag(broken, runId, 100);
    expect((await run(broken, runId)).failed).toBe(1);
    await broken.stop();
    await flag(api, runId, 0, true);
    await lab.pool.query('UPDATE shop_tokens SET access_token_enc=NULL WHERE run_id=$1', [runId]);
    expect((await request(api, runId, migration + '/retry-failed')).migrated).toBe(1);
    const [row] = await tokens(runId);
    expect(await admin(runId, shop, row.access_token_enc)).toBe(200);
    expect((await lab.stats(runId)).byShop[shop]).toMatchObject({ exchangeCalls: 1, replays: 2 });
    expect(await metrics(runId)).toMatchObject({ migrated: 1, replayed: 2, auto_rollbacks: 0 });
  });

  it('T11: purge only verified legacy credentials after their retention deadline', async () => {
    const broken = await lab.startApi(bug);
    const { runId, shops } = await lab.createRun(broken, 3);
    await flag(broken, runId, 100);
    expect(await run(broken, runId, 1)).toMatchObject({ failed: 1, halted: false });
    await broken.stop();
    expect((await run(api, runId)).migrated).toBe(2);
    const purge = () => request(api, runId, '/maintenance/purge-legacy');
    expect(await purge()).toEqual({ purged: 0 });
    await sleep(1050);
    expect(await purge()).toEqual({ purged: 2 });
    const [failed, ...active] = await tokens(runId);
    expect(failed.status).toBe('migration_failed');
    expect(failed.legacy_token_enc).not.toBeNull();
    expect(active.every(row => row.status === 'active' && row.legacy_token_enc === null)).toBe(true);
    expect(await purge()).toEqual({ purged: 0 });
    expect(await metrics(runId)).toMatchObject({ migrated: 2, migration_failed: 1, auto_rollbacks: 0 });
    const { byShop } = await lab.stats(runId);
    expect(shops.every(s => byShop[s].exchangeCalls === 1)).toBe(true);
  });

  it('rejects malformed or out-of-range batch sizes without contacting the exchange', async () => {
    const { runId, shops: [shop] } = await lab.createRun(api, 1);
    await flag(api, runId, 100);
    for (const batchSize of [null, undefined, 0, -1, 1.5, '1', 101]) {
      await request(api, runId, migration + '/run', { batchSize }, 400);
    }
    expect(await attempts(runId)).toEqual([]);
    expect((await lab.stats(runId)).byShop[shop].exchangeCalls).toBe(0);
    expect((await metrics(runId)).migrated).toBe(0);
  });
});
