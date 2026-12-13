import { shop, startHarness, until, type Harness, type Run } from './test-support/harness';
import { keysForPartition } from './test-support/partition';

const attempts = 3;
let h: Harness;
beforeAll(async () => { h = await startHarness({ MAX_ATTEMPTS: String(attempts) }); });
afterAll(async () => { await h?.shutdown(); });

async function projected(r: Run, count: number) {
  return until(async () => {
    const s = await r.state();
    if (s.projection.length === count && !s.outbox.length && s.lag === 0) return s;
  }, count + ' projections with no outstanding offsets');
}

async function rebalance(count: number, fixture = false) {
  const r = await h.run();
  const finish = fixture && await r.capture('ko-rebalance', 'projector.integration.test.ts');
  const a = r.projector('projector-a', { LAB_FAULT: 'projector-crash-after-db' });
  r.projector('projector-b');

  // A group with just one member can briefly own all partitions at startup.
  // Wait for a real split before the relay is allowed to publish anything.
  const members = await until(async () => {
    const { group } = await r.kafka();
    if (group.members.length === 2 && group.members.every(m => m.partitions.length > 0)) return group.members;
  }, 'both group members assigned');
  expect(members.map(m => m.instanceId).sort()).toEqual(['projector-a', 'projector-b']);
  expect(members.flatMap(m => m.partitions).sort()).toEqual([0, 1, 2]);

  const perPartition = count / 3;
  const ids = [0, 1, 2].flatMap(p => keysForPartition(perPartition, p));
  for (const [i, id] of ids.entries()) await r.create(100 + i, id);
  r.relay();
  await until(() => a.exitCode !== null, 'projector-a crash after DB commit');
  expect(a.exitCode).toBe(1);
  const applied = await until(() => r.trace().find(e =>
    e.instanceId === 'projector-a' && e.type === 'projection_applied'), 'DB commit by projector-a');
  expect(members.find(m => m.instanceId === 'projector-a')!.partitions).toContain(applied.partition);

  const s = await projected(r, count);
  const events = r.trace();
  const after = events.slice(events.indexOf(applied) + 1).filter(e => e.instanceId === 'projector-b');
  const assigned = after.findIndex(e => e.type === 'partitions_assigned'
    && Array.isArray(e.partitions) && e.partitions.includes(applied.partition));
  expect(assigned).toBeGreaterThanOrEqual(0);
  expect(after.slice(0, assigned)).toContainEqual(expect.objectContaining({ type: 'partitions_revoked' }));
  const source = { eventId: applied.eventId, partition: applied.partition, offset: applied.offset };
  expect(after.slice(assigned)).toContainEqual(expect.objectContaining({ type: 'message_consumed', ...source }));
  expect(after.slice(assigned)).toContainEqual(expect.objectContaining({ type: 'duplicate_skipped', ...source }));
  expect(events.some(e => e.instanceId === 'projector-a' && e.type === 'offset_committed')).toBe(false);

  const { group } = await r.kafka();
  expect(group.members).toEqual([{ instanceId: 'projector-b', partitions: [0, 1, 2] }]);
  expect(group.committed.map(p => p.offset)).toEqual([perPartition, perPartition, perPartition]);
  const records = await r.read();
  expect(records.map(row => row.key).sort()).toEqual([...ids].sort());
  expect(records).toContainEqual(expect.objectContaining({
    partition: applied.partition, offset: applied.offset, headers: expect.objectContaining({ 'event-id': applied.eventId }),
  }));
  expect(s.metrics).toMatchObject({
    messages_consumed: count + 1, projection_applied: count, duplicate_skipped: 1, stale_skipped: 0,
  });
  expect(s.metrics.rebalances).toBeGreaterThanOrEqual(3);
  expect(s.orders).toHaveLength(count);
  for (const [i, id] of ids.entries()) {
    expect(s.projection).toContainEqual(expect.objectContaining({ order_id: id, total_cents: 100 + i, version: 1 }));
  }
  expect(s.shop_totals).toMatchObject([{ shop, order_count: count }]);
  expect(Number(s.shop_totals[0].total_cents)).toBe(count * 100 + count * (count - 1) / 2);
  if (finish) await finish();
}

it('T6: projector-b takes over and deduplicates the crash-after-DB record among 60 orders', () => rebalance(60));
it('T6 fixture: rebalance with 12 orders', () => rebalance(12, true));

it('T7: crash before DB leaves the offset available after restart', async () => {
  const r = await h.run();
  await r.fault('projector-crash-before-db');
  const a = r.projector();
  r.relay();
  const id = await r.create(230);
  await until(() => a.exitCode !== null, 'crash before projection');
  expect(a.exitCode).toBe(1);
  const before = await r.state();
  expect(before.projection).toEqual([]);
  expect(before.lag).toBe(1);
  expect((await h.db.query('SELECT 1 FROM processed_events WHERE run_id=$1', [r.id])).rowCount).toBe(0);
  const records = await r.read();
  expect(records).toHaveLength(1);
  const [record] = records;
  expect(record.key).toBe(id);

  r.projector();
  const s = await projected(r, 1);
  expect(s.metrics).toMatchObject({ messages_consumed: 2, projection_applied: 1, duplicate_skipped: 0 });
  expect(s.projection).toMatchObject([{ order_id: id, last_event_id: record.headers['event-id'], total_cents: 230 }]);
  expect(s.shop_totals).toMatchObject([{ shop, order_count: 1 }]);
  expect(Number(s.shop_totals[0].total_cents)).toBe(230);
  expect(s.kafka.group.committed).toContainEqual({ partition: record.partition, offset: record.offset + 1, lag: 0 });
});

it('T8: poison is dead-lettered before ten later orders on the same partition', async () => {
  const r = await h.run();
  const finish = await r.capture('ko-poison', 'projector.integration.test.ts');
  const partition = 2;
  const [poison, ...good] = keysForPartition(11, partition);
  await r.fault('poison:' + poison);
  await r.create(999, poison);
  for (const id of good) await r.create(100, id);
  r.projector();
  r.relay();

  const s = await projected(r, 10);
  const source = await r.read();
  expect(source.map(row => row.key)).toEqual([poison, ...good]);
  expect(source.every((row, i) => row.partition === partition && row.offset === i)).toBe(true);
  const { offset, value, headers } = source[0];
  const eventId = headers['event-id'];
  const dlt = await r.read(r.topics.dlt);
  expect(dlt).toMatchObject([{ key: poison, value, headers: {
    'event-id': eventId, 'event-type': 'order.created', 'run-id': r.id, 'source-topic': r.topics.orders,
    'source-partition': String(partition), 'source-offset': String(offset), error: 'poison', attempts: String(attempts),
  } }]);
  expect(s.dlt_records).toMatchObject([{ event_id: eventId, source_partition: partition, attempts, error: 'poison' }]);
  expect(Number(s.dlt_records[0].source_offset)).toBe(offset);
  expect(s.metrics).toMatchObject({
    messages_consumed: 11, projection_applied: 10, dlt_written: 1, consumer_retries: attempts - 1,
  });
  expect(s.projection.map((row: { order_id: string }) => row.order_id).sort()).toEqual([...good].sort());
  expect(s.shop_totals).toMatchObject([{ shop, order_count: 10 }]);
  expect(Number(s.shop_totals[0].total_cents)).toBe(1000);
  expect(s.kafka.group.committed).toContainEqual({ partition, offset: 11, lag: 0 });
  const trace = r.trace().filter(e => e.eventId === eventId && e.instanceId === 'projector-a');
  expect(trace.map(e => e.type)).toEqual([
    'message_consumed', 'consumer_retry', 'consumer_retry', 'dlt_written', 'offset_committed',
  ]);
  await finish();
});
