import type { OrderEvent } from './shared/events';
import { shop, standby, startHarness, until, type Harness } from './test-support/harness';

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h?.shutdown(); });

test('T3: a relay crash after ack replays the same event without charging the shop twice', async () => {
  const r = await h.run();
  const finish = await r.capture('ko-relay-duplicate', 'relay.integration.test.ts');
  r.projector();
  await until(() => r.trace().some(e => e.type === 'partitions_assigned'), 'projector joined');
  await r.fault('relay-crash-after-send');
  const id = await r.create(1250);
  const relay = r.relay();
  await until(() => relay.exitCode !== null, 'relay crashed');
  expect(relay.exitCode).toBe(1);
  const before = await r.state();
  expect(before.outbox).toMatchObject([{ aggregate_id: id, published_at: null }]);
  expect(before.metrics.outbox_published).toBe(0);
  const eventId = before.outbox[0].event_id;
  expect(await r.read()).toMatchObject([{ key: id, offset: 0, headers: { 'event-id': eventId } }]);

  r.relay();
  const state = await until(async () => {
    const s = await r.state();
    if (!s.outbox.length && s.metrics.messages_consumed === 2 && s.lag === 0) return s;
  }, 'replay and second offset committed');
  const messages = await r.read();
  expect(messages).toHaveLength(2);
  const [first, replay] = messages;
  expect(replay).toEqual({ ...first, offset: 1 });
  expect(JSON.parse(replay.value!)).toMatchObject({ eventId, orderId: id, version: 1 });
  const { group } = await r.kafka();
  expect(group.committed).toContainEqual({ partition: first.partition, offset: 2, lag: 0 });
  expect(state.metrics).toMatchObject({ projection_applied: 1, duplicate_skipped: 1, outbox_published: 1 });
  expect(state.projection).toMatchObject([{ order_id: id, last_event_id: eventId, version: 1 }]);
  expect(state.shop_totals).toMatchObject([{ shop, order_count: 1, total_cents: 1250 }]);
  await finish();
});

test('T5: SIGKILL midway through 50 orders hands the lock to the standby exactly once', async () => {
  const r = await h.run();
  r.projector();
  const relays = new Map([['relay-a', r.relay('relay-a')], ['relay-b', r.relay('relay-b')]]);
  const first = await until(() => r.trace().find(e => e.type === 'relay_lock_acquired'), 'first relay');
  const owner = relays.get(first.instanceId)!;
  const ids = [await r.create(100)];
  ids.push(...await Promise.all(Array.from({ length: 24 }, () => r.create(100))));
  await until(() => r.trace().some(e => e.type === 'outbox_published' && e.orderId === ids[0]),
    'first order published by active relay', 30000, 10);

  const killed = Date.now();
  expect(owner.kill('SIGKILL')).toBe(true);
  const takeover = await until(() => r.trace().find(e =>
    e.type === 'relay_lock_acquired' && e.instanceId !== first.instanceId), 'standby takeover', standby + 2000, 10);
  expect(Date.parse(takeover.ts) - killed).toBeGreaterThanOrEqual(0);
  expect(Date.parse(takeover.ts) - killed).toBeLessThanOrEqual(standby + 2000);
  expect(takeover.previous).toBe(first.instanceId);
  expect(owner.signalCode).toBe('SIGKILL');

  // Include a second version spanning the handoff, in addition to the 50 creates.
  await r.patch(ids[0], 150);
  ids.push(...await Promise.all(Array.from({ length: 25 }, () => r.create(100))));
  const state = await until(async () => {
    const s = await r.state();
    if (!s.outbox.length && s.lag === 0 && s.metrics.projection_applied === 51) return s;
  }, 'all 50 orders and cross-relay update applied');
  expect(state.metrics).toMatchObject({ relay_failovers: 1, outbox_published: 51, version_gap: 0 });
  expect(state.shop_totals).toMatchObject([{ shop, order_count: 50, total_cents: 5050 }]);
  expect(state.projection).toHaveLength(50);
  expect(state.projection).toContainEqual(expect.objectContaining({ order_id: ids[0], version: 2, total_cents: 150 }));

  const messages = await r.read();
  const events = messages.map(m => JSON.parse(m.value!) as OrderEvent);
  const created = events.filter(e => e.type === 'order.created');
  expect(new Set(created.map(e => e.eventId)).size).toBe(50);
  expect(new Set(created.map(e => e.orderId))).toEqual(new Set(ids));
  const { rows } = await h.db.query('SELECT event_id FROM outbox WHERE run_id=$1', [r.id]);
  expect(new Set(events.map(e => e.eventId))).toEqual(new Set(rows.map(row => row.event_id)));
  for (const id of ids) {
    const group = messages.filter(m => m.key === id).sort((a, b) => a.offset - b.offset);
    expect(new Set(group.map(m => m.partition)).size).toBe(1);
    const versions = group.map(m => JSON.parse(m.value!).version);
    expect(versions).toEqual([...versions].sort());
    expect([...new Set(versions)]).toEqual(id === ids[0] ? [1, 2] : [1]);
  }
  const { group } = await r.kafka();
  expect(group.committed.reduce((sum, p) => sum + (p.offset ?? 0), 0)).toBe(messages.length);

  // NOTIFY follows transaction commit on the lock session. No publish can
  // precede acquisition, follow loss, or interleave with another owner.
  let active: string | undefined;
  const publishers = new Set<string>();
  for (const e of r.trace()) {
    if (e.type === 'relay_lock_acquired') {
      expect(active).toBeUndefined();
      active = e.instanceId;
    } else if (e.type === 'relay_lock_lost') {
      expect(e.instanceId).toBe(active);
      expect(e.observedBy).toBe(takeover.instanceId);
      active = undefined;
    } else if (e.type === 'outbox_published') {
      expect(e.instanceId).toBe(active);
      publishers.add(e.instanceId);
    }
  }
  expect(active).toBe(takeover.instanceId);
  expect(publishers).toEqual(new Set(relays.keys()));
});
