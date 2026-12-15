import { MongoServerError, Timestamp } from 'mongodb';
import { operationTime, recover } from '../src/resync';
import { strategy } from '../src/strategy';
import { interrupt } from './crash';
import { recorder } from './record';
import { rollPast } from './rollover';
import { consume, Item, ready, start, watch } from './support';

let lab: Awaited<ReturnType<typeof start>>;
beforeAll(async () => { lab = await start(); });
afterAll(async () => { await lab?.close(); });

it('S1: follows insert, update delta and delete in collection order', async () => {
  const items = await lab.db.createCollection<Item>('s1');
  const options = strategy.defaultRead === 'default' ? {} : { fullDocument: strategy.defaultRead };
  await consume(watch(items, options), async stream => {
    expect(await stream.tryNext()).toBeNull();
    await items.insertOne({ _id: 'one', version: 1, padding: 'x'.repeat(128) });
    await items.updateOne({ _id: 'one' }, { $set: { version: 2 } });
    const insert = await stream.next();
    const update = await stream.next();
    await items.deleteOne({ _id: 'one' });
    const deleted = await stream.next();
    expect([insert, update, deleted].map(event => event.operationType)).toEqual(['insert', 'update', 'delete']);
    expect(update).toMatchObject({ updateDescription: { updatedFields: { version: 2 } } });
    expect(update).not.toHaveProperty('fullDocument');
  });
});

it('S2: contrasts updateLookup after two writes with required pre- and post-images', async () => {
  const items = await lab.db.createCollection<Item>('s2', { changeStreamPreAndPostImages: { enabled: true } });
  await items.insertOne({ _id: 'one', version: 0, padding: 'x'.repeat(128) });
  await consume(watch(items, { fullDocument: 'updateLookup' }), async lookup => {
    await consume(watch(items, {
      fullDocument: strategy.pointInTime, fullDocumentBeforeChange: 'required',
    }), async images => {
      expect(await lookup.tryNext()).toBeNull();
      expect(await images.tryNext()).toBeNull();
      await items.updateOne({ _id: 'one' }, { $set: { version: 1 } });
      await items.updateOne({ _id: 'one' }, { $set: { version: 2 } });
      const current = await lookup.next();
      const first = await images.next();
      const second = await images.next();
      expect(current).toMatchObject({ operationType: 'update',
        updateDescription: { updatedFields: { version: 1 } }, fullDocument: { version: 2 } });
      expect(first._id).toEqual(current._id);
      expect(first).toMatchObject({ fullDocumentBeforeChange: { version: 0 }, fullDocument: { version: 1 } });
      expect(second).toMatchObject({ fullDocumentBeforeChange: { version: 1 }, fullDocument: { version: 2 } });
    });
  });
});

it('S3: a crash after an early token loses a sale unless both writes share one transaction', async () => {
  const trace = recorder(lab, 'cs-atomic');
  const lost = await interrupt(lab, trace, 's3_early', 'first');
  const atomic = await interrupt(lab, trace, 's3_atomic', strategy.checkpoint);
  expect(lost.interrupted.token).toEqual(lost.event);
  expect(lost.seen).toEqual(['end']);
  expect(lost.final.amount).toBe(0);
  expect(atomic.final.amount).toBe(7);
  expect(atomic.interrupted).toMatchObject({ token: atomic.seed, amount: 0 });
  expect(atomic.seen).toEqual(['sale', 'end']);
  expect(atomic.final.token).toEqual(atomic.event);
  trace.finish();
});

it('S4: replay after an effect but before checkpoint must not count the same token twice', async () => {
  const trace = recorder(lab, 'cs-idempotent');
  const twice = await interrupt(lab, trace, 's4_blind', 'last');
  const once = await interrupt(lab, trace, 's4_guarded', strategy.deduplicate ? 'dedupe' : 'last');
  for (const run of [twice, once]) {
    expect(run.interrupted).toMatchObject({ amount: 7, token: run.seed });
    expect(run.seen).toEqual(['sale', 'end']);
    expect(run.final.token).toEqual(run.event);
  }
  expect(twice.final.amount).toBe(14);
  expect(once.final.amount).toBe(7);
  expect(once.final.receipts).toBe(1);
  trace.finish();
});

it('S5: fencing the snapshot with operationTime closes the handoff gap', async () => {
  const trace = recorder(lab, 'cs-snapshot');
  const items = await lab.db.createCollection<Item>('s5');
  await items.insertOne({ _id: 'a', version: 1 });
  const at = await operationTime(lab.db);
  const snapshot = await items.find({}, { readConcern: { level: 'majority' } }).toArray();
  await trace.sample('snapshot', { at, snapshot });
  await items.insertOne({ _id: 'gap', version: 1 });
  const late = await ready(items);
  await items.insertOne({ _id: 'tail', version: 1 });
  const lateTail = await consume(late, stream => stream.next());
  if (lateTail.operationType !== 'insert') throw new Error('Expected tail insert');
  await lab.projection.upsert('late', [...snapshot, lateTail.fullDocument]);
  const missed = await lab.projection.versions('late');
  await trace.sample('late-subscription', { token: lateTail._id, missed });
  expect(missed.map(row => row.id)).toEqual(['a', 'tail']);
  await lab.projection.upsert('caught', snapshot);
  const options = strategy.fenceSnapshot ? { startAtOperationTime: at } : { resumeAfter: lateTail._id };
  if (strategy.fenceSnapshot) {
    await consume(watch(items, options), async stream => {
      for (;;) {
        const event = await stream.next();
        if (event.operationType !== 'insert') continue;
        await lab.projection.upsert('caught', [event.fullDocument]);
        await trace.sample('replay-insert', { token: event._id, row: event.fullDocument });
        if (event.documentKey._id === 'tail') break;
      }
    });
  } else {
    await lab.projection.upsert('caught', [lateTail.fullDocument]);
  }
  const caught = await lab.projection.versions('caught');
  await trace.sample('projection', { caught });
  expect(caught.map(row => row.id)).toEqual(['a', 'gap', 'tail']);
  expect(caught).toEqual((await items.find().sort({ _id: 1 }).toArray())
    .map(({ _id: id, version }) => ({ id, version })));
  trace.finish();
});

async function outcome(work: Promise<unknown>) {
  try {
    return { event: await work };
  } catch (error) {
    if (!(error instanceof MongoServerError)) throw error;
    return { code: error.code, name: error.codeName };
  }
}

it('S6: match keeps the resume token; removing or rewriting _id fails on delivery', async () => {
  const items = await lab.db.createCollection<Item>('s6');
  const match = { $match: { operationType: 'insert' } };
  const resumeAfter = await consume(watch(items, {}, [match]), async stream => {
    expect(await stream.tryNext()).toBeNull();
    await items.insertOne({ _id: 'start', version: 0 });
    return (await stream.next())._id;
  });
  await items.insertOne({ _id: 'next', version: 1 });
  const read = (pipeline: object[]) => outcome(consume(watch(items, { resumeAfter }, pipeline), s => s.next()));
  const remove = { $project: { _id: 0 } };
  const replace = { $project: { _id: { $literal: 'not-the-original' }, operationType: 1 } };
  const fatal = { code: 280, name: 'ChangeStreamFatalError' };
  expect(await read([match, remove])).toEqual(fatal);
  expect(await read([match, replace])).toEqual(fatal);
  expect(await read(strategy.keepToken ? [match] : [match, remove]))
    .toMatchObject({ event: { operationType: 'insert', documentKey: { _id: 'next' } } });
});

it('S7: invalidate closes a collection stream; use startAfter rather than resumeAfter', async () => {
  const trace = recorder(lab, 'cs-invalidate');
  const items = await lab.db.createCollection<Item>('s7');
  const token = await consume(await ready(items), async stream => {
    await items.drop();
    const drop = await stream.next();
    const invalid = await stream.next();
    expect([drop.operationType, invalid.operationType]).toEqual(['drop', 'invalidate']);
    await trace.sample('drop', { token: drop._id });
    expect(await stream.hasNext()).toBe(false);
    expect(stream.closed).toBe(true);
    await trace.sample('invalidate', { token: invalid._id, closed: stream.closed });
    return invalid._id;
  });
  await items.insertOne({ _id: 'recreated', version: 1 });
  const bad = await outcome(consume(watch(items, { resumeAfter: token }), stream => stream.next()));
  await trace.sample('resumeAfter', bad);
  expect(bad).toEqual({ code: 260, name: 'InvalidResumeToken' });
  const opening = { [strategy.invalidation]: token };
  const result = await outcome(consume(watch(items, opening), stream => stream.next()));
  await trace.sample(strategy.invalidation, result);
  expect(result).toMatchObject({ event: { operationType: 'insert', documentKey: { _id: 'recreated' } } });
  trace.finish();
});

it('S8: actual oplog rollover reports incomplete history and requires a full resync', async () => {
  const trace = recorder(lab, 'cs-history-lost');
  const items = await lab.db.createCollection<Item>('s8');
  const change = await consume(await ready(items), async stream => {
    await items.insertOne({ _id: 'stale', version: 1 });
    return stream.next();
  });
  if (change.operationType !== 'insert' || !(change.clusterTime instanceof Timestamp)) {
    throw new Error('Expected a timestamped insert');
  }
  await lab.projection.checkpoint('s8', change._id);
  await lab.projection.upsert('s8', [change.fullDocument]);
  await trace.sample('checkpoint', { token: change._id, rows: await lab.projection.versions('s8') });
  await items.deleteOne({ _id: 'stale' });
  await items.insertOne({ _id: 'fresh', version: 2 });
  const rollover = await rollPast(lab, change.clusterTime);
  await trace.sample('oplog-rolled', rollover);
  const stale = (await lab.projection.state('s8')).token;
  const result = await recover(lab.db, items, lab.projection, 's8', stale, strategy.rebuildOnGap, trace.sample);
  expect(result.code).toBe(286);
  expect(result).toEqual({ code: 286, status: 'rebuilt', historyIncomplete: true });
  expect(await lab.projection.versions('s8')).toEqual([
    { id: 'during-resync', version: 1 }, { id: 'fresh', version: 2 },
  ]);
  const { token } = await lab.projection.state('s8');
  expect(token).not.toEqual(stale);
  await items.insertOne({ _id: 'next', version: 1 });
  const next = await consume(watch(items, { resumeAfter: token }), stream => stream.next());
  expect(next).toMatchObject({ operationType: 'insert', documentKey: { _id: 'next' } });
  await trace.sample('resumed', { token: next._id, operationType: next.operationType });
  trace.finish();
});
