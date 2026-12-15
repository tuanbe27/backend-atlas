import { setTimeout as sleep } from 'node:timers/promises';
import { start } from './cluster';
import { Router, waitUntil } from '../src/router';
import { IdSource } from '../src/ids';

const before = process.env.LAB15_BEFORE === '1';
let lab: Awaited<ReturnType<typeof start>>;
beforeAll(async () => { lab = await start(); });
afterAll(async () => { await lab?.close(); });

function observe(id: string, value: object) {
  console.log('OBSERVED', JSON.stringify({ id, ...value }));
}

async function current() {
  return (await lab.p.query('SELECT pg_current_wal_lsn() AS lsn')).rows[0].lsn as string;
}

async function pauseReplay() {
  await lab.s.query('SELECT pg_wal_replay_pause()');
  // The pause request is asynchronous. A WAL record wakes an idle receiver.
  await lab.p.query("INSERT INTO entries SELECT 'tick-' || gen_random_uuid()::text");
  const paused = await waitUntil(async () => (await lab.s.query(
    "SELECT pg_get_wal_replay_pause_state() = 'paused' AS paused"
  )).rows[0].paused, 10000);
  if (!paused) throw new Error('WAL replay failed to pause');
}

async function resume() {
  await lab.s.query('SELECT pg_wal_replay_resume()');
  if (!await lab.router.caughtUp(await current(), 20000)) throw new Error('Standby behind fence');
}

it('D1: a committed write is initially invisible during a replay pause', async () => {
  const { p, s, router } = lab;
  await pauseReplay();
  try {
    await router.write('first');
    const written = await router.visible(p, 'first');
    const stale = await router.visible(s, 'first');
    const served = await router.visible(before ? s : p, 'first');
    observe('D1', { written, stale, served });
    expect({ written, stale }).toEqual({ written: true, stale: false });
    expect(served).toBe(true);
  } finally { await resume(); }
  expect(await router.visible(s, 'first')).toBe(true);
});

it('D2: wait for a WAL fence, fall back once on timeout, then read the replica', async () => {
  const { router, s } = lab;
  await pauseReplay();
  let lsn: string;
  let immediate;
  try {
    await router.write('fenced');
    lsn = await current();
    immediate = before ? { source: 'replica', found: await router.visible(s, 'fenced') }
      : await router.readAfter('fenced', lsn, 60);
  } finally { await resume(); }
  const caughtUp = await router.readAfter('fenced', lsn, 5000);
  observe('D2', { lsn, immediate, caughtUp, fallbacks: router.fallbacks });
  expect(immediate).toEqual({ source: 'primary', found: true });
  expect(caughtUp).toEqual({ source: 'replica', found: true });
  expect(router.fallbacks).toBe(1);
});

it('D3: remote_apply waits for replay before returning from COMMIT', async () => {
  const { p, s, router } = lab;
  await pauseReplay();
  const client = await p.connect();
  const mode = before ? 'local' : 'remote_apply';
  const timings: number[] = [];
  const order: string[] = [];
  async function commit(id: string, level: 'local' | 'remote_apply') {
    await client.query('BEGIN');
    await client.query('SET LOCAL synchronous_commit = ' + level);
    await client.query('INSERT INTO entries VALUES ($1)', [id]);
    const start = performance.now();
    await client.query('COMMIT');
    timings.push(performance.now() - start);
    order.push(id);
    return router.visible(s, id);
  }
  let resumed = false;
  try {
    const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const local = await commit('local-only', 'local');
    const pending = commit('synchronized', mode);
    // Avoid a time threshold: observe the actual SyncRep wait before releasing WAL.
    const waiting = await Promise.race([
      waitUntil(async () => order.includes('synchronized') || (await p.query(
        "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event = 'SyncRep'", [pid]
      )).rowCount === 1, 10000),
      pending.then(() => false),
    ]);
    order.push('resume');
    await resume();
    resumed = true;
    const visible = await pending;
    observe('D3', { local, visible, waiting, order, commitMs: timings });
    expect(local).toBe(false);
    expect(order).toEqual(['local-only', 'resume', 'synchronized']);
    expect(waiting).toBe(true);
    expect(visible).toBe(true);
  } finally {
    if (!resumed) await resume();
    client.release();
  }
});

it('D4: standby rejects writes with 25006 and the router writes to primary', async () => {
  const { p, s, router } = lab;
  const wrong = new Router(s, p);
  await expect(wrong.write('rejected')).rejects.toMatchObject({ code: '25006' });
  const result = await (before ? wrong : router).write('accepted')
    .then(() => 'ok', (e: {code: string}) => e.code);
  observe('D4', { result });
  expect(result).toBe('ok');
  expect(await router.visible(p, 'accepted')).toBe(true);
});

it('D5: replay age grows at idle with no outstanding bytes to the sampled LSN', async () => {
  const measure = async (target: string) => (await lab.s.query(
    `SELECT pg_wal_lsn_diff($1::pg_lsn, pg_last_wal_replay_lsn())::int AS bytes,
            EXTRACT(epoch FROM now() - pg_last_xact_replay_timestamp())::float AS age`, [target]
  )).rows[0];
  await pauseReplay();
  let target: string;
  let behind;
  try {
    await lab.router.write('lag');
    target = await current();
    behind = await measure(target);
  } finally { await resume(); }
  const initial = await measure(target);
  await sleep(120);
  const idle = await measure(target);
  const stale = before ? idle.age > initial.age : idle.bytes > 0;
  observe('D5', { behind, initial, idle, stale });
  expect(behind.bytes).toBeGreaterThan(0);
  expect(idle.bytes).toBeLessThanOrEqual(0);
  expect(idle.age).toBeGreaterThan(initial.age);
  expect(stale).toBe(false);
});

it('D6: range concentrates monotonic inserts; hashing tenants spreads this fixture', async () => {
  const { p } = lab;
  await p.query('INSERT INTO by_id SELECT 30000+i, i%512 FROM generate_series(1,4096) i');
  await p.query('INSERT INTO by_shop SELECT * FROM by_id');
  const range = (await p.query(
    'SELECT tableoid::regclass AS part, count(*)::int AS n FROM by_id GROUP BY tableoid ORDER BY part'
  )).rows;
  const hash = (await p.query(
    'SELECT tableoid::regclass AS part, count(*)::int AS n FROM by_shop GROUP BY tableoid ORDER BY part'
  )).rows;
  const routed = before ? range : hash;
  observe('D6', { range, hash, partitions: routed.length });
  expect(range).toEqual([{ part: 'range_3', n: 4096 }]);
  expect(routed).toHaveLength(4);
  expect(routed.reduce((sum, row) => sum + row.n, 0)).toBe(4096);
  expect(Math.max(...routed.map(row => row.n))).toBeLessThan(range[0].n);
});

it('D7: time-ordered UUIDv7 uses no more B-tree pages than random v4 for 200k inserts', async () => {
  const { p } = lab;
  const v4 = await p.query('INSERT INTO uuid_v4 SELECT gen_random_uuid() FROM generate_series(1,200000)');
  const v7 = await p.query(before ?
    'INSERT INTO uuid_v7 SELECT gen_random_uuid() FROM generate_series(1,200000)' :
    'INSERT INTO uuid_v7 SELECT lab_uuid7(1700000000000 + i) FROM generate_series(1,200000) i ORDER BY i');
  const block = Number((await p.query('SHOW block_size')).rows[0].block_size);
  const random = Number((await p.query("SELECT pg_relation_size('uuid_v4_pkey') AS bytes")).rows[0].bytes);
  const ordered = Number((await p.query("SELECT pg_relation_size('uuid_v7_pkey') AS bytes")).rows[0].bytes);
  const version = (await p.query(
    'SELECT DISTINCT substr(id::text, 15, 1) AS version FROM uuid_v7'
  )).rows.map(row => row.version);
  observe('D7', { version, random, ordered, pages: [random / block, ordered / block] });
  expect([v4.rowCount, v7.rowCount]).toEqual([200000, 200000]);
  expect(version).toEqual(['7']);
  expect(ordered).toBeGreaterThan(0);
  expect(ordered / block).toBeLessThanOrEqual(random / block);
});

it('D8: machine bits, rollover and rollback protect IDs; only strings survive JSON exactly', async () => {
  let ms = 1700000000000;
  let waits = 0;
  const clock = { millisSinceEpoch: () => ms, waitForTick: async () => { waits++; ms++; } };
  const a = new IdSource(1, clock);
  const b = new IdSource(2, clock);
  const first = await a.next();
  const other = await b.next();
  expect(first).not.toBe(other);
  let last = first;
  for (let i = 1; i < 4096; i++) {
    const next = await a.next();
    expect(next).toBe(last + 1n);
    last = next;
  }
  expect(waits).toBe(0);
  const rolled = await a.next();
  expect(rolled >> 22n).toBe((first >> 22n) + 1n);
  expect(rolled & 4095n).toBe(0n);
  expect(waits).toBe(1);
  ms--;
  await expect(a.next()).rejects.toThrow('clock rollback');
  ms++;
  const response = await a.response();
  const rounded = JSON.parse(response.id);
  const result = JSON.parse(JSON.stringify(before ? { id: rounded } : response));
  observe('D8', { expected: response.id, actual: result.id, rounded, waits });
  expect(BigInt(response.id)).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER));
  expect(BigInt(rounded)).not.toBe(BigInt(response.id));
  expect(result.id).toBe((rolled + 1n).toString());
});
