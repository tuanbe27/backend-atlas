import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { before, call, databaseToStop, eventually, fleet, infrastructure, Infrastructure, meteredFleet, proxy, record } from './fixtures';

let infra: Infrastructure;
beforeAll(async () => { infra = await infrastructure(); });

test('S1: shared session remains valid after round robin moves to another process', async () => {
  const { instances } = await fleet(infra, 3);
  const lb = await proxy(instances.map(item => item.url));
  const login = await call(lb + '/session', { method: 'POST' });
  const across = await call(lb + '/session?ticket=' + login.data.ticket);
  record('S1', { login: login.status, source: login.data.id, across: across.status, target: across.data.id ?? 'next-by-round-robin' });
  expect(login.status).toBe(200);
  expect(across.status).toBe(200);
  expect(across.data.id).not.toBe(login.data.id);
});

test('S2: Redis atomically enforces one quota across three live processes and expires the window', async () => {
  const { instances } = await fleet(infra, 3);
  const lb = await proxy(instances.map(item => item.url));
  const first = await Promise.all(Array.from({ length: 30 }, () => call(lb + '/quota')));
  const accepted = first.filter(item => item.status === 200);
  const denied = first.filter(item => item.status === 429);
  const visited = [...new Set(first.map(item => item.upstream))].sort();
  const ttl = await infra.redis.pttl('lab18:quota');
  const counter = Number(await infra.redis.get('lab18:quota'));
  await eventually(() => infra.redis.exists('lab18:quota'), n => n === 0, 6000);
  const next = await call(lb + '/quota');
  record('S2', { accepted: accepted.length, denied: denied.length, counter, ttl, visited, next: next.data.count });
  expect(accepted.map(item => item.data.count).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(denied).toHaveLength(20);
  expect(visited).toEqual(['0', '1', '2']);
  expect(counter).toBe(30);
  expect(ttl).toBeGreaterThan(0);
  expect(next.status).toBe(200);
  expect(next.data.count).toBe(1);
});
test.todo('S2: per-instance baseline rate-limit failure comparison is not implemented');

test('S3: a confirmed database write invalidates the shared price for the other process', async () => {
  const { instances: [a, b] } = await fleet(infra, 2);
  // Prime B, write via A, and read via B. Both URLs use real loopback NestJS servers.
  await call(a.url + '/prices', { method: 'POST', body: { sku: 'lab-price', price: 10 } });
  const first = await call(b.url + '/prices?sku=lab-price');
  await call(a.url + '/prices', { method: 'POST', body: { sku: 'lab-price', price: 12 } });
  const changed = await call(b.url + '/prices?sku=lab-price');
  const refreshed = before ? await eventually(() => call(b.url + '/prices?sku=lab-price'), r => r.data.price === 12, 6000) : changed;
  record('S3', { initial: first.data.price, changed: changed.data.price, refreshed: refreshed.data.price, reader: changed.data.id });
  expect(first.data.price).toBe(10);
  expect(changed.data.price).toBe(12);
});

test('S4: competing scheduled ticks and an expired lease cannot duplicate the period', async () => {
  const { instances: [a, b] } = await fleet(infra, 2);
  const at = Date.now() + 160;
  const enqueue = (item: typeof a, slot: string, when: number, hold = false) =>
    item.child.send({ type: 'schedule', at: when, slot, hold });
  const finished = (item: typeof a, slot: string) => item.awaitMessage(m => m.type === 'cron' && m.slot === slot && m.state !== 'acquired');
  enqueue(a, 'same-tick', at);
  enqueue(b, 'same-tick', at);
  const sameTick = await Promise.all([finished(a, 'same-tick'), finished(b, 'same-tick')]);
  enqueue(a, 'expired', Date.now() + 60, true);
  const holder = await a.awaitMessage(m => m.type === 'cron' && m.slot === 'expired' && m.state === 'acquired');
  const ttl = await infra.redis.pttl('lab18:scheduled:expired');
  const expired = await eventually(() => infra.redis.exists('lab18:scheduled:expired'), e => e === 0);
  enqueue(b, 'expired', Date.now() + 50);
  const successor = await finished(b, 'expired');
  a.child.send({ type: 'release', gate: 'expired' });
  const resumed = await finished(a, 'expired');
  const table = before ? 'lab18_reports_before' : 'lab18_reports';
  const count = async (slot: string) => (await infra.pg.query('SELECT count(*)::int AS n FROM ' + table + ' WHERE slot = $1', [slot])).rows[0].n as number;
  const concurrent = await count('same-tick');
  const afterExpiry = await count('expired');
  record('S4', { concurrent, afterExpiry, sameTick: sameTick.map(row => row.state), holder: holder.state, ttl, expired, successor: successor.state, resumed: resumed.state });
  expect(concurrent).toBe(1);
  expect(afterExpiry).toBe(1);
  expect(ttl).toBeGreaterThan(0);
  expect(expired).toBe(0);
  expect(sameTick.map(row => row.state).sort()).toEqual(['contended', 'inserted']);
  expect(successor.state).toBe('inserted');
  expect(resumed.state).toBe('already-present');
});

test('S5: readiness withdraws only the live origin whose actual database stops', async () => {
  const secondary = await databaseToStop();
  const { instances } = await fleet(infra, 3, secondary.url);
  const broken = instances[2];
  expect((await call(broken.url + '/ready')).status).toBe(200);
  await secondary.stop();
  const live = await call(broken.url + '/live');
  const ready = await call(broken.url + '/ready');
  const lb = await proxy(instances.map(item => item.url), before ? 'live' : 'ready');
  const replies = [];
  for (let i = 0; i < 9; i++) replies.push(await call(lb + '/db-work'));
  const failed = replies.filter(item => item.status !== 200).length;
  const healthy = [...new Set(replies.filter(item => item.status === 200).map(item => item.data.id))].sort();
  record('S5', { live: live.status, ready: ready.status, failed, healthy });
  expect(live.status).toBe(200);
  expect(ready.status).toBe(503);
  expect(failed).toBe(0);
  expect(healthy).toEqual(['0', '1']);
});

test('S6: readiness withdrawal and drain preserve in-flight requests during rolling restart', async () => {
  const group = await fleet(infra, 3);
  const addresses: Array<string | null> = group.instances.map(item => item.url);
  const lb = await proxy(addresses, 'ready');
  let failures = 0;
  const established: number[] = [];
  const whileUpdating: number[] = [];
  for (let index = 0; index < 3; index++) {
    const worker = group.instances[index];
    const gate = 'rolling-' + index;
    const onlyTarget = await proxy([worker.url], 'ready');
    const held = call(onlyTarget + '/slow?gate=' + gate).then(r => r.status, () => 502);
    await worker.awaitMessage(m => m.type === 'request-started' && m.gate === gate);
    if (before) await worker.kill();
    else {
      worker.child.kill('SIGTERM');
      await worker.awaitMessage(m => m.type === 'withdrawing');
      const readiness = await call(worker.url + '/ready');
      expect(readiness.status).toBe(503);
    }
    // New work flows through the real round robin as the target is withdrawn.
    for (let i = 0; i < 6; i++) {
      const reply = await call(lb + '/live');
      whileUpdating.push(reply.status);
      if (reply.status !== 200) failures++;
      else expect(reply.data.id).not.toBe(String(index));
    }
    if (!before) {
      worker.child.send({ type: 'release', gate });
      const finished = once(worker.child, 'exit');
      worker.child.send({ type: 'close' });
      await finished;
    }
    const heldStatus = await held;
    established.push(heldStatus);
    if (heldStatus !== 200) failures++;
    const replacement = await group.processAt(index);
    addresses[index] = replacement.url;
  }
  record('S6', { failures, established, available: whileUpdating.length });
  expect(whileUpdating).toHaveLength(18);
  expect(failures).toBe(0);
  expect(established).toEqual([200, 200, 200]);
});

test('S7: upload via one process is readable via another only on shared storage', async () => {
  const { instances } = await fleet(infra, 3);
  const lb = await proxy(instances.map(item => item.url));
  const uploaded = await call(lb + '/fixture-file', { method: 'POST', body: { value: 'catalog fixture contents' } });
  const downloaded = await call(lb + '/fixture-file');
  record('S7', { uploaded: uploaded.status, source: uploaded.data.id, downloaded: downloaded.status, target: downloaded.data.id ?? 'next-by-round-robin' });
  expect(uploaded.status).toBe(200);
  expect(downloaded.status).toBe(200);
  expect(downloaded.data.id).not.toBe(uploaded.data.id);
  expect(downloaded.data.value).toBe('catalog fixture contents');
});

test('S8: equal CPU caps yield more throughput with three workers, less gain with one shared database gate', async () => {
  const origins = await meteredFleet(infra);
  const single = await proxy(origins.slice(0, 1));
  const scaled = await proxy(before ? origins.slice(0, 1) : origins);
  const sample = async (url: string, shared = false) => {
    const started = performance.now();
    const responses = await Promise.all(Array.from({ length: 12 }, () => call(url + '/cpu?shared=' + (shared ? 'yes' : 'no'), { timeoutMs: 45000 })));
    const ms = performance.now() - started;
    const data = responses.filter(item => item.status === 200).map(item => item.data);
    return {
      completed: data.length, ms: Math.round(ms), rps: data.length * 1000 / ms,
      instances: new Set(data.map(item => item.id)).size,
      backends: new Set(data.map(item => item.pid).filter(Boolean)).size,
      digests: new Set(data.map(item => item.digest)).size,
    };
  };
  await Promise.all(origins.map(item => call(item + '/cpu'))); // Warm each worker before comparisons.
  const cpu1 = await sample(single);
  const cpu3 = await sample(scaled);
  const db1 = await sample(single, true);
  const db3 = await sample(scaled, true);
  const cpuGain = cpu3.rps / cpu1.rps;
  const dbGain = db3.rps / db1.rps;
  record('S8', { cpu1, cpu3, db1, db3, cpuGain, dbGain });
  expect([cpu1.completed, cpu3.completed, db1.completed, db3.completed]).toEqual([12, 12, 12, 12]);
  expect([cpu1.digests, cpu3.digests, db1.digests, db3.digests]).toEqual([1, 1, 1, 1]);
  expect(cpu3.instances).toBe(3);
  expect(cpuGain).toBeGreaterThan(1);
  expect(dbGain).toBeLessThan(cpuGain);
  expect(dbGain).toBeLessThan(3);
  expect(db3.backends).toBeGreaterThan(db1.backends);
});
