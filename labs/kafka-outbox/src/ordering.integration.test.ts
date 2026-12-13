import { randomUUID } from 'node:crypto';
import { headers, type OrderEvent } from './shared/events';
import { producer, send } from './shared/kafka';
import { shop, startHarness, until, type Harness } from './test-support/harness';
import { keysForPartition } from './test-support/partition';

let h: Harness;
beforeAll(async () => { h = await startHarness({ MAX_ATTEMPTS: '3' }); });
afterAll(async () => { await h?.shutdown(); });

async function ordering(count: number, updates: number, fixture = false) {
  const r = await h.run();
  const finish = fixture && await r.capture('ko-key-ordering', 'ordering.integration.test.ts');
  r.projector();
  r.relay();
  const ids: string[] = [];
  for (let p = 0; p < count; p++) ids.push(await r.create(0, keysForPartition(1, p)[0]));
  for (let n = 1; n <= updates; n++) {
    for (const [i, id] of ids.entries()) await r.patch(id, n * 100 + i);
  }

  const versions = updates + 1;
  const total = count * versions;
  await until(() => r.trace().filter(e => e.type === 'outbox_published').length === total, 'all interleaved writes');
  const records = await r.read();
  expect(records).toHaveLength(total);
  for (const [partition, orderId] of ids.entries()) {
    const history = records.filter(row => row.key === orderId).sort((a, b) => a.offset - b.offset);
    expect(history).toHaveLength(versions);
    for (const [offset, record] of history.entries()) {
      expect(record).toMatchObject({ partition, offset });
      expect(JSON.parse(record.value!)).toMatchObject({ orderId, version: offset + 1 });
    }
  }

  const state = await until(async () => {
    const s = await r.state();
    if (!s.outbox.length && s.lag === 0 && s.metrics.projection_applied === total) return s;
  }, 'ordered projections and committed offsets');
  expect(state.metrics).toMatchObject({ version_gap: 0, stale_skipped: 0, duplicate_skipped: 0, dlt_written: 0 });
  expect(state.projection).toHaveLength(count);
  const { group } = await r.kafka();
  for (const [i, order_id] of ids.entries()) {
    const row = { order_id, version: versions, total_cents: updates * 100 + i };
    expect(state.orders).toContainEqual(expect.objectContaining(row));
    expect(state.projection).toContainEqual(expect.objectContaining(row));
    expect(group.committed).toContainEqual({ partition: i, offset: versions, lag: 0 });
  }
  expect(state.shop_totals).toMatchObject([{ shop, order_count: count }]);
  expect(Number(state.shop_totals[0].total_cents)).toBe(count * updates * 100 + count * (count - 1) / 2);
  if (finish) await finish();
}

it('T4: 3 interleaved orders keep all 31 versions in key order', () => ordering(3, 30));
it('T4 fixture: two keys with five updates each', () => ordering(2, 5, true));

it('stale event is skipped; a gap retries without retaining its inbox entry', async () => {
  const r = await h.run();
  r.projector();
  r.relay();
  const id = await r.create(100);
  await r.patch(id, 200);
  await until(() => r.trace().some(e => e.type === 'offset_committed' && e.version === 2), 'version 2 committed');
  const [first, second] = await r.read();

  // Distinct event ids prevent the inbox from masking the version checks.
  const stale: OrderEvent = { ...JSON.parse(first.value!), eventId: randomUUID() };
  const gap: OrderEvent = { ...JSON.parse(second.value!), eventId: randomUUID(), version: 4,
    data: { status: 'created', totalCents: 400 } };
  const p = await producer(h.broker);
  try {
    for (const e of [stale, gap]) await send(p, r.id, r.topics.orders, id, JSON.stringify(e), headers(r.id, e));
  } finally {
    await p.disconnect();
  }
  const state = await until(async () => {
    const s = await r.state();
    if (s.lag === 0 && s.metrics.dlt_written === 1) return s;
  }, 'gap dead-lettered');
  expect(state.metrics).toMatchObject({
    stale_skipped: 1, version_gap: 1, consumer_retries: 2, projection_applied: 2, duplicate_skipped: 0,
  });
  expect(state.dlt_records).toMatchObject([{ event_id: gap.eventId, attempts: 3, error: 'version_gap' }]);
  expect(state.projection).toMatchObject([{ order_id: id, version: 2, total_cents: 200,
    last_event_id: second.headers['event-id'] }]);
  expect(Number(state.shop_totals[0].total_cents)).toBe(200);
  const inbox = await h.db.query('SELECT event_id FROM processed_events WHERE run_id=$1', [r.id]);
  expect(inbox.rows.map(row => row.event_id).sort()).toEqual([
    first.headers['event-id'], second.headers['event-id'], stale.eventId,
  ].sort());
});
