import { once } from 'node:events';
import { WebSocket } from 'ws';
import { BUFFER_LIMIT, FRAME_SIZE, sendBounded } from '../src/hub';
import { ASSET, FILE } from '../src/downloads';
import { delivery, get, idleProxy, openEvents, redisBus, sharedCache, socket, until } from './fixtures';

const before = process.env.LAB16_BEFORE === '1';
function observe(id: string, data: object) {
  console.log('OBSERVED ' + JSON.stringify({ id, ...data }));
}

it('R1: reconnect after a real disconnect, replay just the gap or request a snapshot', async () => {
  const { url, feed } = await delivery({ capacity: before ? 0 : 3 });
  const first = await openEvents(url);
  feed.publish('one');
  await until(() => first.ids().length === 1);
  first.stream.destroy();
  await until(() => feed.openStreams === 0);
  feed.publish('two');
  feed.publish('three');
  const next = await openEvents(url, first.ids().at(-1));
  feed.publish('four');
  await until(() => next.ids().includes(4));
  const ids = [...first.ids(), ...next.ids()];
  next.stream.destroy();
  await until(() => feed.openStreams === 0);
  for (const event of ['five', 'six', 'seven', 'eight']) feed.publish(event);
  const stale = await openEvents(url, 4);
  await until(() => stale.body().includes('event: reset'));
  observe('R1', { ids, stale: stale.body() });
  expect(ids).toEqual([1, 2, 3, 4]);
  expect(next.values()).toEqual(['two', 'three', 'four']);
  expect(stale.body()).toBe('event: reset\n' + 'data: reload\n\n');
  expect(feed.retained).toBe(3);
});

it('R2: a proxy cuts silent SSE but forwards heartbeat comments past its idle deadline', async () => {
  async function run(heartbeats: boolean) {
    const { url, feed } = await delivery();
    const proxy = await idleProxy(url, 5);
    const client = await openEvents(proxy.url);
    for (const tick of [2, 4, 6, 8, 10]) {
      proxy.advanceTo(tick);
      if (proxy.cut()) break;
      if (heartbeats) {
        feed.heartbeat();
        await until(() => client.body().split(': heartbeat\n\n').length - 1 === tick / 2);
      }
    }
    if (proxy.cut()) await until(() => client.stream.readableEnded);
    else {
      feed.publish('still here');
      await until(() => client.values().includes('still here'));
    }
    return { cut: proxy.cut(), comments: client.body().split(': heartbeat\n\n').length - 1 };
  }
  const silent = await run(false);
  const periodic = await run(!before);
  observe('R2', { silent, periodic });
  expect(silent).toEqual({ cut: true, comments: 0 });
  expect(periodic).toEqual({ cut: false, comments: 5 });
});

it('R3: a client on A gets a B update only through Redis Pub/Sub', async () => {
  const bus = await redisBus();
  const a = await delivery();
  const b = await delivery();
  await bus.subscribe(a.hub);
  await bus.subscribe(b.hub);
  const lb = { connect: () => socket(a), emit: (data: string, shared: boolean) =>
    shared ? bus.publish(data) : b.hub.broadcast(data) };
  const client = await lb.connect();
  const local = await socket(b);
  const atPublisher: string[] = [];
  local.on('message', data => atPublisher.push(data.toString()));
  const received: string[] = [];
  client.on('message', data => received.push(data.toString()));
  await lb.emit('local-only', false);
  await lb.emit('update', !before);
  // Same publisher, subscription and socket: the marker bounds the absence check.
  await lb.emit('barrier', true);
  await until(() => received.includes('barrier') && atPublisher.includes('barrier'));
  observe('R3', { received, atPublisher });
  expect(atPublisher).toEqual(['local-only', 'update', 'barrier']);
  expect(received).toEqual(['update', 'barrier']);
});

it('R4: enforce a byte budget for a paused WebSocket reader and close with 4008', async () => {
  const app = await delivery();
  const reader = await socket(app);
  reader.pause();
  const peer = [...app.hub.clients][0];
  const frame = Buffer.alloc(FRAME_SIZE);
  // Finite diagnostic ceiling even when the policy is absent.
  let firstCrossing = 0;
  let peak = 0;
  for (let n = 0; n < 512; n++) {
    if (before) peer.send(frame);
    else if (!sendBounded(peer, frame)) break;
    peak = Math.max(peak, peer.bufferedAmount);
    if (!firstCrossing && peak > BUFFER_LIMIT) firstCrossing = peak;
    if (peak > BUFFER_LIMIT + 2 * 1024 * 1024) break;
  }
  const closed = once(reader, 'close');
  if (peer.readyState === WebSocket.OPEN) peer.close(1000, 'end of sample');
  reader.resume();
  const [code, reason] = await closed;
  observe('R4', { firstCrossing, peak, code, reason: reason.toString() });
  expect(firstCrossing).toBeGreaterThan(BUFFER_LIMIT);
  expect(peak).toBeLessThanOrEqual(BUFFER_LIMIT + FRAME_SIZE + 10);
  expect(code).toBe(4008);
  expect(reason.toString()).toBe('slow reader');
});

it('R5: conditional GET saves a body, and the shared cache never mixes users', async () => {
  const { url } = await delivery({ publicProfiles: before });
  const cache = sharedCache(url);
  const a = await cache.read('A');
  const b = await cache.read('B');
  const asset = await get(url + ASSET);
  const cached = await get(url + ASSET, { 'If-None-Match': asset.headers.etag! });
  observe('R5', { a: a.body, b: b.body, policy: b.headers['cache-control'],
    conditional: cached.status, bytes: cached.bytes });
  expect([a.body, b.body]).toEqual(['profile A', 'profile B']);
  expect(b.headers['cache-control']).toBe('private, no-store');
  expect(ASSET).toMatch(/^\/asset\.[a-f0-9]{12}\.txt$/);
  expect(asset.headers['cache-control']).toMatch(/^public, max-age=\d+/);
  expect(asset.status).toBe(200);
  expect(asset.bytes).toBeGreaterThan(0);
  expect(cached.headers.etag).toBe(asset.headers.etag);
  expect([cached.status, cached.bytes]).toEqual([304, 0]);
});

it('R6: verify path, parameters, signature and expiry for a simulated download URL', async () => {
  let now = 5;
  const { url, downloads } = await delivery({ now: () => before ? 5 : now });
  const path = downloads.sign('/files/report', 'small', 10);
  const status = async (request: string) => (await get(url + request)).status;
  const valid = await status(path);
  const changedPath = await status(path.replace('report', 'other'));
  const changedQuery = await status(path.replace('small', 'large'));
  const extraQuery = await status(path + '&copy=1');
  now = 10;
  const expired = await status(path);
  observe('R6', { valid, changedPath, changedQuery, extraQuery, expired });
  expect([valid, changedPath, changedQuery, extraQuery, expired]).toEqual([200, 403, 403, 403, 403]);
});

it('R7: single ranges return exactly the requested bytes; impossible ranges return 416', async () => {
  const { url } = await delivery({ ignoreRanges: before });
  const range = (value: string) => get(url + ASSET, { Range: value });
  const part = await range('bytes=3-7');
  const invalid = await range('bytes=9-3');
  const beyond = await range('bytes=' + FILE.length + '-');
  observe('R7', { status: part.status, body: part.body, invalid: invalid.status, beyond: beyond.status });
  expect(part.status).toBe(206);
  expect(part.body).toBe(FILE.subarray(3, 8).toString());
  expect(part.headers['content-range']).toBe('bytes 3-7/' + FILE.length);
  expect((await range('bytes=8-')).body).toBe(FILE.subarray(8).toString());
  expect((await range('bytes=-3')).body).toBe(FILE.subarray(-3).toString());
  expect([invalid.status, beyond.status]).toEqual([416, 416]);
  expect(beyond.headers['content-range']).toBe('bytes */' + FILE.length);
});

it('R8: compare short GET, validators, held GET and SSE over one simulated timeline', async () => {
  const { url, feed } = await delivery();
  const stream = await openEvents(url);
  const samples = () => ({ requests: 0, bytes: 0, unchanged: 0, values: [] as string[], tag: '' });
  type Sample = ReturnType<typeof samples>;
  const plain = samples(), conditional = samples(), long = samples();
  async function sample(s: Sample, path: string, validator: boolean) {
    s.requests++;
    const reply = await get(url + path, validator && s.tag ? { 'If-None-Match': s.tag } : {});
    s.bytes += reply.bytes;
    if (reply.status === 200) {
      s.tag = reply.headers.etag!;
      if (s.values.at(-1) !== reply.body) s.values.push(reply.body);
    } else {
      expect(reply.status).toBe(path === '/long' ? 204 : 304);
      expect(reply.bytes).toBe(0);
      s.unchanged++;
    }
  }
  const states = ['A', 'B', 'C'].map(value => value.repeat(128));
  feed.publish(states[0]);
  await sample(long, '/long', true);
  let pending = sample(long, '/long', true);
  await until(() => feed.waiters === 1);
  for (let tick = 0; tick <= 10; tick++) {
    feed.advanceTo(tick);
    if (tick === 2 || tick === 7) feed.publish(states[tick === 2 ? 1 : 2]);
    await sample(plain, '/short', false);
    await sample(conditional, '/short', !before);
    if (!feed.waiters) {
      await pending;
      if (tick === 10) break;
      pending = sample(long, '/long', true);
      await until(() => feed.waiters === 1);
    }
  }
  await until(() => stream.values().length === 3);
  const count = ({ requests, bytes, unchanged }: Sample) => ({ requests, bytes, unchanged });
  const sse = { requests: feed.connections, bytes: Buffer.byteLength(stream.body()) };
  observe('R8', { plain: count(plain), conditional: count(conditional), long: count(long), sse });
  for (const s of [plain, conditional, long]) expect(s.values).toEqual(states);
  expect(stream.values()).toEqual(states);
  expect(long.unchanged).toBe(2);
  expect(conditional.requests).toBe(plain.requests);
  expect(conditional.bytes).toBeLessThan(plain.bytes);
  expect(conditional.unchanged).toBe(8);
  expect(long.requests).toBeLessThan(conditional.requests);
  expect(long.bytes).toBe(conditional.bytes);
  expect(sse.requests).toBeLessThan(long.requests);
  expect(sse.bytes).toBeGreaterThan(long.bytes); // IDs and framing count too
  expect(sse.bytes).toBeLessThan(plain.bytes);
});
