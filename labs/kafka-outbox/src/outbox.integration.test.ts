import { randomUUID } from 'node:crypto';
import type { OrderEvent } from './shared/events';
import { shop, startHarness, until, type Harness, type Run } from './test-support/harness';

let h: Harness;
beforeAll(async () => { h = await startHarness({ MAX_ORDERS_PER_RUN: '20' }); });
afterAll(async () => { await h?.shutdown(); });

async function drained(r: Run, orders: number) {
  return until(async () => {
    if (!r.trace().some(e => e.type === 'partitions_assigned')) return;
    const state = await r.state();
    if (!state.outbox.length && !state.lag && state.projection.length === orders) return state;
  }, 'outbox published, projection complete and all offsets committed');
}

async function verifyCreations(r: Run, ids: string[], failures: number) {
  const state = await drained(r, ids.length);
  expect(state.metrics).toMatchObject({
    orders_written: ids.length, outbox_published: ids.length, outbox_publish_failed: failures,
    projection_applied: ids.length, duplicate_skipped: 0,
  });
  expect(state.dlt_records).toHaveLength(0);
  const { rows } = await h.db.query<{ event_id: string; published_at: Date; attempts: number }>(
    'SELECT event_id,published_at,attempts FROM outbox WHERE run_id=$1', [r.id]);
  expect(rows).toHaveLength(ids.length);
  expect(rows.every(row => row.published_at !== null)).toBe(true);
  expect(rows.reduce((sum, row) => sum + row.attempts, 0)).toBe(failures);

  const messages = await r.read();
  const events = messages.map(m => {
    const event: OrderEvent = JSON.parse(m.value!);
    expect(m.key).toBe(event.orderId);
    expect(m.headers).toMatchObject({
      'event-id': event.eventId, 'run-id': r.id, 'event-type': 'order.created',
    });
    expect(event).toMatchObject({ type: 'order.created', shop, version: 1 });
    return event;
  });
  expect(events.map(e => e.eventId).sort()).toEqual(rows.map(row => row.event_id).sort());
  expect(events.map(e => e.orderId).sort()).toEqual([...ids].sort());
  const { group } = await r.kafka();
  expect(group.committed.reduce((sum, p) => sum + (p.offset ?? 0), 0)).toBe(ids.length);
  for (const { orderId, eventId, data } of events) {
    expect(state.projection).toContainEqual(expect.objectContaining({
      order_id: orderId, last_event_id: eventId, total_cents: data.totalCents, version: 1,
    }));
  }
}

test('T1: rollback leaves neither order nor outbox; 20 commits produce 20 records', async () => {
  const r = await h.run();
  const path = r.root + '/orders';
  for (const body of [
    {}, { shop: 'bad.example', totalCents: 1 }, { shop, totalCents: '1' },
    { shop, totalCents: -1 }, { shop, totalCents: 0.5 }, { shop, totalCents: 10_000_001 },
    { shop, totalCents: 1, version: 7 },
  ]) await h.request(path, 'POST', body, 400);

  const failedId = randomUUID();
  await r.fault('next-order-id:' + failedId);
  await r.fault('rollback-order');
  await h.request(path, 'POST', { shop, totalCents: 12 }, 500);
  const ids = await Promise.all(Array.from({ length: 20 }, (_, i) => r.create(i === 19 ? 10_000_000 : i)));
  await h.request(path, 'POST', { shop, totalCents: 1 }, 409);
  const { rows } = await h.db.query(
    `SELECT o.order_id,b.aggregate_id FROM orders o FULL JOIN outbox b
       ON o.run_id=b.run_id AND o.order_id=b.aggregate_id
     WHERE coalesce(o.run_id,b.run_id)=$1`, [r.id]);
  expect(rows.map(row => row.order_id).sort()).toEqual([...ids].sort());
  expect(rows.map(row => row.aggregate_id).sort()).toEqual([...ids].sort());
  expect(ids).not.toContain(failedId);
  r.projector();
  r.relay();
  await verifyCreations(r, ids, 0);
  expect(r.trace().some(e => e.orderId === failedId)).toBe(false);
});

test('T2: five Kafka send failures do not lose any of ten commits', async () => {
  const r = await h.run();
  await r.fault('kafka-fail-send:5');
  const ids = await Promise.all(Array.from({ length: 10 }, (_, i) => r.create(i)));
  r.projector();
  r.relay();
  await verifyCreations(r, ids, 5);
});

test('T2: retry the failed version before later rows for that order', async () => {
  const r = await h.run();
  const id = await r.create(10);
  await r.patch(id, 20);
  await r.patch(id, 30);
  const other = await r.create(40);
  await r.fault('kafka-fail-send:1');
  // All versions must be in the same batch, even on a fast relay.
  r.relay('relay-a', { RELAY_BATCH: '4' });
  r.projector();
  await until(() => r.trace().filter(e => e.type === 'outbox_published').length === 4, 'four broker acks');
  const sameKey = (await r.read()).filter(m => m.key === id).sort((a, b) => a.offset - b.offset);
  expect(sameKey.map(m => JSON.parse(m.value!).version)).toEqual([1, 2, 3]);
  expect(r.trace().find(e => e.type === 'outbox_published')?.orderId).toBe(other);
  const state = await drained(r, 2);
  expect(state.metrics).toMatchObject({ outbox_publish_failed: 1, version_gap: 0, projection_applied: 4 });
  expect(state.projection).toContainEqual(expect.objectContaining({ order_id: id, total_cents: 30, version: 3 }));
});

test('fixture ko-outbox: T1 with five orders then T2 with ten orders', async () => {
  const r = await h.run();
  const finish = await r.capture('ko-outbox', 'outbox.integration.test.ts');
  r.projector();
  r.relay();
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push(await r.create(i + 1));
  await drained(r, 5);
  await r.fault('kafka-fail-send:5');
  for (let i = 0; i < 10; i++) ids.push(await r.create(i + 10));
  await verifyCreations(r, ids, 5);
  await finish();
});
