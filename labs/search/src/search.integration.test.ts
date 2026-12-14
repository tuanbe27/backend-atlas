import { setTimeout as delay } from 'node:timers/promises';
import { boot } from './api/main';
import { sweep } from './api/runs';
import { Change, close, Doc, es, names, pool } from './shared/core';
import { watermarks } from './shared/stream';
import { observe } from './test-support/recorder';
import type { state } from './shared/state';

let app: Awaited<ReturnType<typeof boot>>;
let base: string;
let id: string;
let n: ReturnType<typeof names>;
let trace: Awaited<ReturnType<typeof observe>>;
const exporting = Boolean(process.env.TRACE_EXPORT_DIR);

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(base + path, body === undefined ? {} :
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(path + ': ' + response.status + ' ' + await response.text());
  return response.json() as Promise<T>;
}
const publish = (...changes: Change[]) => call('/runs/' + id + '/products', changes);
const search = (q: string, filter = '') => call<(Doc & {
  _score: number; _version: number; matchedFields: string[];
})[]>('/runs/' + id + '/search?q=' + encodeURIComponent(q) + filter);
const status = () => call<Awaited<ReturnType<typeof state>>>('/runs/' + id + '/state');
const fault = (fault: string) => call('/__lab/runs/' + id + '/faults', { fault });
const item = (productId: string, version = 1, title = 'Áo thun', deleted = false): Change => ({
  type: deleted ? 'product.deleted' : 'product.upserted', shop: 'demo.myshopify.com', productId, version,
  data: { title, description: 'Cotton', sku: 'SKU-' + productId, priceCents: 1000,
    tags: ['cotton'], status: deleted ? 'deleted' : 'active' },
});

beforeAll(async () => {
  app = await boot(0);
  base = 'http://localhost:' + (app.getHttpServer().address() as { port: number }).port;
});
beforeEach(async () => {
  id = (await call<{ runId: string }>('/runs', {})).runId;
  n = names(id);
  trace = await observe(id);
});
afterEach(async () => {
  if (!id) return;
  try { await trace?.finish(expect.getState().currentTestName!); }
  finally {
    await pool.query('UPDATE runs SET expires_at=now() WHERE run_id=$1', [id]);
    await sweep();
    id = '';
  }
});
afterAll(async () => { await app?.close(); await close(); });

it('T1 exact SKU, strict fields and analyzed title', async () => {
  await publish(item('abc'));
  expect((await search('SKU-abc'))[0].matchedFields).toContain('sku');
  expect(await search('abc')).toHaveLength(0);
  expect(await search('áo', '&tag=cotton&shop=demo.myshopify.com')).toHaveLength(1);
  expect(await search('áo', '&tag=other')).toHaveLength(0);
  expect(await search('áo', '&shop=other.myshopify.com')).toHaveLength(0);
  const term = (title: string) => es.count({ index: n.read, query: { term: { title } } });
  expect((await term('Áo thun')).count).toBe(0);
  expect((await term('áo')).count).toBe(1);
  await expect(es.index({ index: n.write, id: 'strict', document: { extra: 1 } }))
    .rejects.toMatchObject({ meta: { statusCode: 400 } });
});

it('T2 folds Vietnamese and ranks exact accents first', async () => {
  trace.record('se-vi-search');
  await publish(item('cotton', 1, 'Áo thun cotton'), item('exact'), item('plain', 1, 'Ao thun'), item('grave', 1, 'Ào thun'));
  expect((await search('ao thun')).map(h => h.productId)).toContain('cotton');
  const hits = await search('áo thun');
  console.log('T2', hits.map(h => [h.title, h._score]));
  for (const title of ['Ao thun', 'Ào thun']) {
    expect(hits.find(h => h.title === 'Áo thun')!._score).toBeGreaterThan(hits.find(h => h.title === title)!._score);
  }
});

it('T3 keeps v3 after stale v2 and duplicate v3', async () => {
  trace.record('se-version-order');
  await publish(item('p', 3));
  await publish(item('p', 2, 'older'));
  expect((await search('áo'))[0]).toMatchObject({ version: 3, _version: 3 });
  await publish(item('p', 3));
  expect((await status()).metrics).toMatchObject({ stale_skipped: 1, duplicate_skipped: 1, product_indexed: 1 });
  expect((await search('áo'))[0]._version).toBe(3);
});

it('T4 prevents resurrection beyond physical delete retention', async () => {
  trace.record('se-delete-resurrect');
  await es.indices.putSettings({ index: n.v1, settings: { 'index.gc_deletes': '50ms' } });
  await publish(item('p', 3));
  await publish(item('p', 5, 'Áo thun', true));
  // Negative control: do not assume the GC deadline from a sleep. Wait until
  // ES really accepts v4 over a hard v5 delete on this very shard.
  const control = { index: n.write, id: 'control', version_type: 'external' as const, refresh: true };
  await es.index({ ...control, version: 3, document: item('control', 3).data });
  await es.delete({ ...control, version: 5 });
  const end = Date.now() + 15000;
  for (;;) {
    try {
      await es.index({ ...control, version: 4, document: item('control', 4).data });
      break;
    } catch (e) {
      if ((e as {statusCode?: number}).statusCode !== 409 || Date.now() > end) throw e;
      await delay(25);
    }
  }
  expect(await search('SKU-control')).toHaveLength(1);
  await publish(item('p', 4));
  expect(await search('SKU-p')).toHaveLength(0);
  expect((await status()).metrics.stale_skipped).toBe(1);
});

it('T5 retries only a rejected item in a 50-item bulk before committing', async () => {
  trace.record('se-bulk-partial');
  await fault('bulk-item-fail:p17:1');
  await publish(...Array.from({ length: 50 }, (_, i) => item('p' + i)));
  const s = await status();
  await trace.flush();
  expect(s.es.indices[0].count).toBe(50);
  expect(s.lag).toBe(0);
  expect(s.metrics).toMatchObject({ bulk_partial_failure: 1, indexer_retry: 1, product_indexed: 50, offset_committed: 1 });
  expect(trace.events.filter(e => e.type === 'product_indexed' && e.attempt === 1)).toHaveLength(49);
  expect(trace.events.find(e => e.type === 'bulk_partial_failure')).toMatchObject({ productId: 'p17', size: 50 });
  expect(trace.events.find(e => e.type === 'indexer_retry')).toMatchObject({ active: 49, lag: 50 });
  expect(trace.events.at(-2)).toMatchObject({ type: 'product_indexed', productId: 'p17', attempt: 2 });
  expect(trace.events.at(-1)).toMatchObject({ type: 'offset_committed', size: 50 });
});

it('T6 restarts a killed indexer and replays uncommitted writes', async () => {
  await fault('indexer-crash-after-bulk');
  await publish(item('one', 2), item('two', 7));
  const s = await status();
  await trace.flush();
  expect(s.metrics).toMatchObject({ indexer_restarted: 1, product_indexed: 2, duplicate_skipped: 2, offset_committed: 1 });
  const first = trace.events.find(e => e.type === 'product_indexed');
  const retry = trace.events.find(e => e.type === 'duplicate_skipped');
  expect(first?.instanceId).not.toBe(retry?.instanceId);
  expect(s.lag).toBe(0);
  expect((await search('SKU-one'))[0]._version).toBe(2);
  expect((await search('SKU-two'))[0]._version).toBe(7);
});

it('T7 replays Kafka into v2 and atomically swaps both aliases under reads and writes', async () => {
  trace.record('se-reindex-alias');
  const size = exporting ? 50 : 1000;
  const original = Array.from({ length: size }, (_, i) => item('p' + i));
  const delta = [item('p1', 2, 'Áo thun mới'), item('p2', 2, 'Áo thun', true), item('new')];
  await publish(...original);
  let running = true, queries = 0, errors = 0, empty = 0;
  const reader = (async () => {
    do {
      try { if (!(await search('áo')).length) empty++; }
      catch { errors++; }
      queries++;
      await delay(exporting ? 120 : 10);
    } while (running);
  })();
  let aliases;
  try {
    const copy = call<{ read: string; write: string }>('/runs/' + id + '/reindex', {});
    const end = Date.now() + 30000;
    while (!trace.events.some(e => e.type === 'reindex_started')) {
      if (Date.now() > end) throw new Error('No replay start');
      await delay(10);
    }
    [aliases] = await Promise.all([copy, publish(...delta)]);
  } finally { running = false; await reader; }
  await trace.flush();
  console.log('T7', { size, queries, errors, empty });
  expect(queries).toBeGreaterThan(1);
  expect({ errors, empty }).toEqual({ errors: 0, empty: 0 });
  expect(aliases).toEqual({ read: n.v2, write: n.v2 });
  const started = trace.events.findIndex(e => e.type === 'reindex_started');
  const swapped = trace.events.findIndex(e => e.type === 'alias_swapped');
  const during = trace.events.slice(started + 1, swapped);
  expect(during.some(e => e.type === 'product_indexed' && e.index === n.write && e.productId === 'new')).toBe(true);
  expect(during.filter(e => e.type !== 'search_executed').at(-1)).toMatchObject({ type: 'reindex_caught_up', lag: 0 });
  expect((await status()).lag).toBe(0);
  const expected = new Map<string, number>();
  for (const e of [...original, ...delta]) {
    if (e.type === 'product.deleted') expected.delete(e.productId);
    else expected.set(e.productId, e.version);
  }
  const hits = await es.search<Doc>({ index: n.v2, query: { term: { status: 'active' } }, size: 2000, version: true });
  expect(hits.hits.hits.length).toBe(expected.size);
  expect(new Map(hits.hits.hits.map(doc => [doc._id, doc._version]))).toEqual(expected);
  await publish(item('p1', 3, 'Áo thun v3'));
  expect((await search('SKU-p1'))[0]._version).toBe(3);
  expect((await es.get({ index: n.v1, id: 'p1' }))._version).toBe(2);
});

it('T8 distinguishes default near-real-time writes from refresh=wait_for', async () => {
  // Hold the automatic refresh window open instead of racing a one-second timer.
  await es.indices.putSettings({ index: n.v1, settings: { refresh_interval: '-1' } });
  await es.index({ index: n.write, id: 'first', document: item('first').data });
  expect((await es.get({ index: n.read, id: 'first' })).found).toBe(true);
  expect(await search('SKU-first')).toHaveLength(0);
  await es.indices.putSettings({ index: n.v1, settings: { refresh_interval: '200ms' } });
  await es.index({ index: n.write, id: 'second', document: item('second').data, refresh: 'wait_for' });
  expect(await search('SKU-second')).toHaveLength(1);
  expect(await search('SKU-first')).toHaveLength(1);
});

it('T9 sends poison to the DLT without blocking the partition', async () => {
  await fault('poison:bad');
  await publish(item('bad'));
  expect(await search('SKU-bad')).toHaveLength(0);
  await publish(item('bad', 2));
  expect((await search('SKU-bad'))[0]._version).toBe(2);
  const s = await status();
  expect(s.lag).toBe(0);
  expect(s.metrics).toMatchObject({ indexer_retry: 2, dlt_written: 1, bulk_partial_failure: 3 });
  expect(s.db.dlt_records[0]).toMatchObject({ attempts: 3 });
  expect((await watermarks(n.dlt))[0].highWatermark).toBe(1);
});

it('T10 isolates infrastructure and disables all lab faults by default', async () => {
  expect(process.env.PRIVATE_ES).toBe('verified');
  await fault('poison:ok');
  process.env.LAB_MODE = 'false';
  try {
    await expect(fault('indexer-crash-after-bulk')).rejects.toThrow(': 404');
    await publish(item('ok'));
    expect(await search('SKU-ok')).toHaveLength(1);
  } finally { process.env.LAB_MODE = 'true'; }
});
