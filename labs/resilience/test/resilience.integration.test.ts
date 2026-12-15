import { recorder } from './record';
import { fixture } from './fixture';
import { Gate } from '../src/policies';
import { type Call, type Reply } from '../src/transport';

let f: Awaited<ReturnType<typeof fixture>>;
const recordings = process.env.TRACE_EXPORT_DIR ? recorder(process.env.TRACE_EXPORT_DIR) : undefined;
let trace: ReturnType<ReturnType<typeof recorder>['start']> | undefined;
beforeEach(async () => {
  f = await fixture();
  trace = recordings?.start(f, expect.getState().currentTestName!);
});
afterAll(() => recordings?.save());
afterEach(async () => { await f.close(); });

it('R1 bounds in-flight work even when a server never responds', async () => {
  const { http, service, held, clock } = f;
  f.plans.push(...Array(5).fill({ mode: 'hold' }));
  const pending = [];
  for (let n = 1; n <= 3; n++) {
    pending.push(http.send({ path: '/unbounded' }));
    await f.waitForHeld(n);
    clock.advance(5000);
    expect(held.size).toBe(n);
    trace?.take({ type: 'wait_result', case: 'unbounded', held: held.size, statuses: [] });
  }
  f.release();
  await Promise.all(pending);
  await f.waitForHeld(0);

  const calls = Promise.all([service.read(1000), service.read(1000)]);
  await f.waitForHeld(2);
  clock.advance(999);
  expect(held.size).toBe(2);
  trace?.take({ type: 'wait_result', case: 'bounded-pending', held: held.size, statuses: [] });
  clock.advance(1);
  // Let synchronous abort events and Node's nextTick error handlers settle.
  const checkpoint = new Promise<string>(resolve => setImmediate(() => resolve('still pending')));
  const result = await Promise.race([calls.then(rows => rows.map(r => r.status)), checkpoint]);
  expect(result).toEqual([504, 504]);
  await f.waitForHeld(0);
  if (Array.isArray(result)) trace?.take({ type: 'wait_result', case: 'bounded-aborted', held: held.size, statuses: [...result] });
});

it('R2 sends only the unspent part of a one-second deadline', async () => {
  f.plans.push({ cost: 650 }, { cost: 300 });
  const fitStart = f.calls.length;
  const fit = await f.service.pair(1000);
  expect(fit.status).toBe(200);
  trace?.deadline('fits', fitStart, fit.status);
  expect(f.calls.map(c => c.timeout)).toEqual(['1000', '350']);
  f.plans.push({ cost: 650 }, { cost: 351 });
  const secondStart = f.calls.length;
  const second = await f.service.pair(1000);
  expect(second.status).toBe(504);
  trace?.deadline('second-expired', secondStart, second.status);
  f.plans.push({ cost: 1001 });
  const firstStart = f.calls.length;
  const first = await f.service.pair(1000);
  expect(first.status).toBe(504);
  trace?.deadline('first-expired', firstStart, first.status);
  expect(f.calls.map(c => c.path)).toEqual(['/first', '/second', '/first', '/second', '/first']);
});

it('R3 limits retry amplification to one layer and at most 10% extra calls', async () => {
  // A finite, sequential comparison against the fixture, with 3 attempts per layer.
  const three = async (call: () => Promise<Reply>) => {
    let reply = await call();
    for (let i = 1; reply.status === 503 && i < 3; i++) reply = await call();
    return reply;
  };
  f.plans.push(...Array(27 + 60).fill({ status: 503 }));
  const leaf = () => f.http.send({ path: '/control' }, 1000);
  await three(() => three(() => three(leaf)));
  expect(f.calls).toHaveLength(27);
  trace?.budget('stacked');

  for (let n = 1; n <= 20; n++) {
    expect((await f.service.query({ path: '/bounded' })).status).toBe(503);
    const retries = f.calls.length - 27 - n;
    expect(retries).toBeLessThanOrEqual(n / 10);
    if (n === 9 || n === 10 || n === 20) trace?.budget('single-layer');
  }
  expect(f.calls.filter(c => c.path === '/bounded')).toHaveLength(22);
  expect(f.service.budget).toMatchObject({ requests: 20, retries: 2 });
});

it('R4 distinguishes retryable errors, waits for 429 and requires a key for POST', async () => {
  const { service, plans, calls, clock } = f;
  const run = (call: Call = { path: '/item' }, ms = 5000) => {
    // Synthetic successes pre-fund the budget so a full bucket cannot mask a policy bug.
    for (let i = 0; i < 20; i++) service.budget.recordRequest();
    return service.query(call, ms);
  };
  for (const status of [400, 401, 409]) {
    const before = calls.length;
    plans.push({ status });
    expect((await run()).status).toBe(status);
    expect(calls.length - before).toBe(1);
  }
  const post: Call = { path: '/order', method: 'POST' };
  plans.push({ status: 503 });
  expect((await run(post)).status).toBe(503);
  plans.push({ status: 503 }, {});
  expect((await run({ ...post, key: 'order-7' })).status).toBe(200);
  expect(calls.slice(-2).map(c => [c.key, c.method])).toEqual([
    ['order-7', 'POST'], ['order-7', 'POST'],
  ]);
  plans.push({ mode: 'close' }, {});
  const before = calls.length;
  expect((await run()).status).toBe(200);
  expect(calls.length - before).toBe(2);

  plans.push({ status: 429, retryAfter: '2' }, {});
  const secondsStart = calls.length;
  const seconds = await run();
  expect(seconds.status).toBe(200);
  trace?.retry('seconds', secondsStart, seconds.status);
  expect(calls.at(-1)!.at - calls.at(-2)!.at).toBe(2000);
  expect(calls.at(-1)!.timeout).toBe('3000');
  const retryAt = Math.ceil(clock.now() / 1000) * 1000 + 1000;
  plans.push({ status: 429, retryAfter: new Date(retryAt).toUTCString() }, {});
  const dateStart = calls.length;
  const date = await run();
  expect(date.status).toBe(200);
  trace?.retry('date', dateStart, date.status);
  expect(calls.at(-1)!.at).toBe(retryAt);

  const count = calls.length;
  plans.push({ status: 429, retryAfter: '12' });
  const lateStart = calls.length;
  const late = await run();
  expect(late.status).toBe(429);
  trace?.retry('too-late', lateStart, late.status);
  expect(calls.length).toBe(count + 1);
  plans.push({ status: 503 }, { status: 503 }, { status: 503 });
  expect((await run()).status).toBe(503);
  expect(calls.length).toBe(count + 4);
});

it('R5 opens above half failures, admits one probe and closes only on recovery', async () => {
  const { service, plans, calls, clock } = f;
  const state = () => service.breaker.state;
  const states = [state()];
  trace?.take({ type: 'breaker_result', case: 'initial', status: null });
  for (const status of [200, 503, 200, 503]) {
    plans.push({ status });
    const sample = await service.protectedRead();
    expect(sample.status).toBe(status);
    trace?.take({ type: 'breaker_result', case: 'sample', status: sample.status });
    expect(state()).toBe('closed');
  }
  plans.push({ status: 503 });
  const opened = await service.protectedRead();
  trace?.take({ type: 'breaker_result', case: 'opened', status: opened.status });
  expect(state()).toBe('open');
  states.push(state());
  clock.advance(999);
  const blocked = await service.protectedRead();
  expect(blocked.status).toBe(503);
  trace?.take({ type: 'breaker_result', case: 'blocked', status: blocked.status });
  expect(calls).toHaveLength(5);

  clock.advance(1);
  plans.push({ mode: 'hold' });
  const probe = service.protectedRead();
  await f.waitForHeld(1);
  trace?.take({ type: 'breaker_result', case: 'probe', status: null });
  states.push(state());
  const probeBusy = await service.protectedRead();
  expect(probeBusy.status).toBe(503);
  trace?.take({ type: 'breaker_result', case: 'probe-busy', status: probeBusy.status });
  expect(calls).toHaveLength(6);
  f.release(503);
  const failed = await probe;
  expect(failed.status).toBe(503);
  trace?.take({ type: 'breaker_result', case: 'failed', status: failed.status });
  states.push(state());
  clock.advance(1000);
  const recovered = service.protectedRead();
  trace?.take({ type: 'breaker_result', case: 'probing-again', status: null });
  states.push(state());
  const success = await recovered;
  expect(success.status).toBe(200);
  trace?.take({ type: 'breaker_result', case: 'recovered', status: success.status });
  states.push(state());
  console.log('R5', states.join(' -> '));
  expect(states).toEqual(['closed', 'open', 'half-open', 'open', 'half-open', 'closed']);
  const normal = await service.protectedRead();
  expect(normal.status).toBe(200);
  trace?.take({ type: 'breaker_result', case: 'normal', status: normal.status });
  expect(calls).toHaveLength(8);
});

it('R6 keeps B available while A holds its entire pool', async () => {
  const shared = new Gate(0);
  f.plans.push({ mode: 'hold' });
  const busy = shared.run(() => f.http.send({ path: '/A' }, 1000));
  await f.waitForHeld(1);
  const sharedB = await shared.run(() => f.http.send({ path: '/B' }, 1000));
  expect(sharedB.status).toBe(503);
  trace?.take({ type: 'pool_result', case: 'shared-b', status: sharedB.status });
  expect(f.calls).toHaveLength(1);
  f.release();
  await busy;
  await f.waitForHeld(0);

  f.plans.push({ mode: 'hold' });
  const slow = f.service.endpoint('A');
  await f.waitForHeld(1);
  const isolatedA = await f.service.endpoint('A');
  expect(isolatedA.status).toBe(503);
  trace?.take({ type: 'pool_result', case: 'isolated-a', status: isolatedA.status });
  const isolatedB = await f.service.endpoint('B');
  expect(isolatedB.status).toBe(200);
  trace?.take({ type: 'pool_result', case: 'isolated-b', status: isolatedB.status });
  expect(f.calls.map(c => c.path)).toEqual(['/A', '/A', '/B']);
  f.release();
  await slow;
  const releasedA = await f.service.endpoint('A');
  expect(releasedA.status).toBe(200);
  trace?.take({ type: 'pool_result', case: 'released-a', status: releasedA.status });
});

it('R7 rejects excess work before it queues and lowers p99 for successful requests', async () => {
  const burst = async (label: 'fifo' | 'bounded', call: () => Promise<Reply>) => {
    f.plans.push(...Array(100).fill({ cost: 20 }));
    const start = f.clock.now();
    const rows = await Promise.all(Array.from({ length: 100 }, async () => {
      const { status } = await call();
      return { status, ms: f.clock.now() - start };
    }));
    const accepted = rows.filter(r => r.status === 200).map(r => r.ms).sort((a, b) => a - b);
    const rejected = rows.filter(r => r.status === 503);
    expect(rejected.every(r => r.ms === 0)).toBe(true);
    const sample = { p99: accepted[Math.ceil(accepted.length * 0.99) - 1], rejected: rejected.length };
    trace?.take({ type: 'shed_result', case: label, ...sample, status: rejected[0]?.status ?? null });
    return sample;
  };
  const fifo = new Gate(Infinity);
  const without = await burst('fifo', () => fifo.run(() => f.http.send({ path: '/search' }, 5000)));
  const withLimit = await burst('bounded', () => f.service.search());
  console.log('R7 virtual ms (successful requests only)', { without, withLimit });
  expect(without).toEqual({ p99: 1980, rejected: 0 });
  expect(withLimit.rejected).toBe(95);
  expect(f.calls).toHaveLength(105);
  expect(withLimit.p99).toBeLessThan(without.p99 / 4);
});

it('R8 degrades cached recommendations but never invents a payment result', async () => {
  const { plans, service } = f;
  plans.push({ status: 503 }, { body: '["book"]' }, { status: 503 },
    { status: 401 }, { body: 'receipt' }, { status: 503, body: 'not confirmed' });
  const cold = await service.recommendations();
  expect(cold.status).toBe(503);
  trace?.fallback('cold', cold);
  const fresh = await service.recommendations();
  expect(fresh).toEqual({ status: 200, items: ['book'], stale: false });
  trace?.fallback('fresh', fresh);
  const cached = await service.recommendations();
  expect(cached).toEqual({ status: 200, items: ['book'], stale: true });
  trace?.fallback('cached', cached);
  const unauthorized = await service.recommendations();
  expect(unauthorized.status).toBe(401);
  trace?.fallback('unauthorized', unauthorized);
  const paid = await service.payment();
  expect(paid.status).toBe(200);
  trace?.fallback('paid', paid);
  const unconfirmed = await service.payment();
  expect(unconfirmed).toMatchObject({ status: 503, body: 'not confirmed' });
  trace?.fallback('unconfirmed', unconfirmed);
  expect(f.calls.slice(-2).map(c => c.method)).toEqual(['POST', 'POST']);
});
