import { log } from './shared/config';
import type { OrderEvent } from './shared/events';
import { producer, send } from './shared/kafka';
import { emit } from './shared/trace';
import { shop, startHarness, until, type Harness, type Run } from './test-support/harness';
import type { RecordRead } from './test-support/reader';

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h?.shutdown(); });

async function rollSegments(r: Run, tails: Map<number, number>) {
  const p = await producer(h.broker);
  const markers: RecordRead[] = [];
  try {
    for (const [partition, offset] of tails) {
      const key = 'test-roll-' + partition;
      const headers = { 'run-id': r.id, 'test-only': 'segment-roll' };
      const ack = await send(p, r.id, r.topics.state, key, 'roll', headers, partition);
      expect(ack).toEqual({ partition, offset }); // No intervening writes.
      markers.push({ key, value: 'roll', headers, ...ack });
    }
    return markers;
  } finally {
    await p.disconnect();
  }
}

async function observeCompaction(r: Run) {
  const tails = new Map<number, number>();
  for (const { partition, high } of await h.admin.fetchTopicOffsets(r.topics.state)) {
    if (Number(high) > 0) tails.set(partition, Number(high));
  }
  // Compaction can remove records even before our first read, but not rewind offsets.
  expect([...tails.values()].reduce((a, b) => a + b, 0)).toBe(106);
  let before: RecordRead[] | undefined;
  let markers: RecordRead[] | undefined;
  return until(async () => {
    // The second poll is past segment.ms (500 ms). The append rolls the frozen
    // tail into a closed segment so even the final versions can be cleaned.
    if (before && !markers) markers = await rollSegments(r, tails);
    const rows = await r.read(r.topics.state); // Fresh consumer, low watermark to EOF.
    if (!before || !markers) {
      before = rows;
      return;
    }
    expect(rows).toEqual(expect.arrayContaining(markers));
    const after = rows.filter(row => tails.get(row.partition) !== row.offset);
    if (new Set(after.map(row => row.key)).size !== after.length) return;
    return { before, after };
  }, 'one compacted state per key', 90_000, 1_000);
}

it('T9: compaction keeps the latest state and honours the cancellation tombstone', async () => {
  const r = await h.run();
  const finish = await r.capture('ko-compaction', 'compaction.integration.test.ts');
  r.relay('relay-a');
  r.projector('projector-a');
  const prices = [100, 200, 300, 400, 500];
  const ids = await Promise.all(prices.map(price => r.create(price)));
  for (let n = 1; n <= 20; n++) {
    await Promise.all(ids.map((id, i) => r.patch(id, prices[i] + n)));
  }
  const cancelled = ids[4];
  const cancelledAt = Date.now();
  await r.remove(cancelled);

  const state = await until(async () => {
    const s = await r.state();
    if (!s.outbox.length && s.lag === 0 && s.metrics.projection_applied === 106) return s;
  }, 'all orders published, projected and committed');
  expect(state.metrics).toMatchObject({
    orders_written: 106, outbox_published: 106, tombstones_published: 1, version_gap: 0,
  });
  expect(state.dlt_records).toEqual([]);
  expect(state.orders).toHaveLength(5);
  expect(state.projection).toHaveLength(5);
  expect(state.shop_totals).toMatchObject([{ shop, order_count: 4, total_cents: 1080 }]);

  const history = await r.read();
  expect(history).toHaveLength(106);
  const { before, after } = await observeCompaction(r);
  const latest = ids.map((orderId, i) => {
    const removed = orderId === cancelled;
    const version = removed ? 22 : 21;
    const status = removed ? 'cancelled' : 'created';
    const totalCents = prices[i] + 20;
    const changes = history.filter(row => row.key === orderId);
    expect(changes).toHaveLength(version);
    const last = changes.at(-1)!;
    const event: OrderEvent = JSON.parse(last.value!);
    expect(event).toMatchObject({
      orderId, shop, version, type: removed ? 'order.cancelled' : 'order.updated', data: { status, totalCents },
    });
    const db = { order_id: orderId, shop, version, status, total_cents: totalCents };
    expect(state.orders).toContainEqual(expect.objectContaining(db));
    expect(state.projection).toContainEqual(expect.objectContaining({ ...db, last_event_id: event.eventId }));

    const record = before.filter(row => row.key === orderId).at(-1)!;
    expect(record).toMatchObject({
      partition: last.partition, value: removed ? null : last.value,
      headers: { 'run-id': r.id, 'event-id': event.eventId, 'event-type': event.type },
    });
    return record;
  });

  const tombstone = latest[4];
  const { partition, offset } = tombstone;
  expect(r.trace()).toContainEqual(expect.objectContaining({
    type: 'tombstone_published', instanceId: 'relay-a', partition, offset,
    orderId: cancelled, eventId: tombstone.headers['event-id'],
  }));
  const retained = after.some(row => row.key === cancelled);
  if (!retained) expect(Date.now() - cancelledAt).toBeGreaterThanOrEqual(5_000);
  const expected = retained ? latest : latest.slice(0, 4);
  expect(after).toHaveLength(expected.length);
  expect(after).toEqual(expect.arrayContaining(expected));

  const observation = {
    instanceId: 'test-reader', topic: r.topics.state, partition, offset, orderId: cancelled,
    before: before.length, after: after.length, tombstone: retained ? 'retained' : 'expired',
  };
  await emit(r.id, 'compaction_observed', observation, h.db);
  log.info({observation}, 'compaction_observed');
  await finish();
});
