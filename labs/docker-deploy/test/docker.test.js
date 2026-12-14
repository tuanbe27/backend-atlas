const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { optimized, naive, canary, context, command, docker, compose, inspect, sql, run,
  grace, until, prepare, build, start, cleanup, record } = require('./docker');
const { shutdown } = require('./shutdown');

let cold, baseline;
beforeAll(async () => {
  prepare();
  const flags = process.env.LAB9_REUSE_CACHE === 'true' ? [] : ['--no-cache'];
  cold = await build(optimized, flags);
  baseline = await build(naive, [...flags, '-f', 'Dockerfile.naive', '--build-arg', 'LAB_CANARY=' + canary]);
});
afterAll(cleanup);

test('T1: optimized image has only production files and is smaller', async () => {
  const size = async image => Number(await docker('image', 'inspect', '--format', '{{.Size}}', image));
  const base = fs.readFileSync('Dockerfile', 'utf8').split(' ')[1];
  await docker('pull', '--quiet', base);
  const baseBytes = await size(base);
  const engine = await docker('version', '--format', '{{.Server.Version}}');
  const storage = await docker('info', '--format', '{{.Driver}}');
  const before = await size(naive);
  const after = await size(optimized);
  const files = new Set((await run(optimized, 'find', '/app')).split('\n'));
  const dev = Object.entries(require('../package-lock.json').packages).filter(([, p]) => p.dev);
  const leaked = dev.filter(([name]) => files.has('/app/' + name));
  record('T1', { engine, storage, base, baseBytes, before, after, percentSmaller: +((before - after) * 100 / before).toFixed(2),
    filesListed: files.size, devChecked: dev.length, devFound: leaked.length });
  expect(baseBytes).toBeGreaterThan(0);
  expect(after).toBeGreaterThan(baseBytes);
  expect(after).toBeLessThan(before);
  expect(files.has('/app/dist/main.js')).toBe(true);
  expect(dev.length).toBeGreaterThan(0);
  expect(leaked).toEqual([]);
  for (const file of ['src', 'app/src', 'test', '.env', '.git']) expect(files.has('/app/' + file)).toBe(false);
});

test('T2: unprivileged, root filesystem read-only, /tmp writable', async () => {
  const { id } = await start();
  const uid = Number(await docker('exec', id, 'id', '-u'));
  const host = (await inspect(id)).HostConfig;
  const write = await docker('exec', id, 'node', '-e', `
    const fs = require('node:fs');
    fs.writeFileSync('/tmp/probe', 'tmpfs');
    try { fs.writeFileSync('/app/probe', 'immutable'); } catch (error) { console.log(error.code); }
  `);
  record('T2', { uid, readOnly: host.ReadonlyRootfs, tmpfs: host.Tmpfs, write });
  expect(uid).toBeGreaterThan(0);
  expect(host.ReadonlyRootfs).toBe(true);
  expect(host.Tmpfs['/tmp']).toBeDefined();
  expect(host.CapDrop).toContain('ALL');
  expect(host.SecurityOpt.join()).toContain('no-new-privileges');
  expect(write).toMatch(/^(EROFS|EACCES)$/);
});

test('T3: docker stop drains a real two-second order via init and direct Node', async () => {
  const rounds = process.env.LAB9_REPEAT === '10' ? 10 : 1;
  const results = [];
  for (let round = 1; round <= rounds; round++) {
    const after = await shutdown(optimized);
    const before = await shutdown(naive);
    results.push({ before, after });
    record('T3', results);
    expect(after).toMatchObject({ tree: ['docker-init', 'node'], http: 200, exit: 0,
      readyDuringDrain: 503, newOrder: 503, saved: 1, signalReceived: true, poolClosed: true, oom: false });
    expect(after.stopMs).toBeLessThan(grace);
    console.log('T3 consecutive pass ' + round + '/' + rounds);
  }
});

test('T4: Compose waits for healthy Postgres, only readiness depends on DB', async () => {
  if (fs.existsSync(path.join(context, 'override.json'))) await compose('down', '-v');
  const { id, origin } = await start();
  const pg = await compose('ps', '-q', 'postgres');
  const healthy = (await inspect(pg)).State.Health.Log.find(line => line.ExitCode === 0).End;
  const started = (await inspect(id)).State.StartedAt;
  const probes = async () => Promise.all(['live', 'ready'].map(async name =>
    (await fetch(origin + '/health/' + name)).status));
  const before = await probes();
  await compose('stop', 'postgres');
  const outage = await probes();
  await compose('start', 'postgres');
  await until(async () => (await probes())[1] === 200);
  const recovered = await probes();
  record('T4', { healthy, started, before, outage, recovered });
  expect(Date.parse(healthy)).toBeLessThanOrEqual(Date.parse(started));
  expect(before).toEqual([200, 200]);
  expect(outage).toEqual([200, 503]);
  expect(recovered).toEqual([200, 200]);
});

test('T5: named volume keeps a real order across down, not down -v', async () => {
  const { origin } = await start();
  const runId = randomUUID();
  const response = await fetch(origin + '/orders', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId }),
  });
  expect(response.status).toBe(200);
  const count = () => sql("SELECT count(*) FROM orders WHERE run_id = '" + runId + "'");
  const initial = await count();
  await compose('down');
  await start();
  const kept = await count();
  await compose('down', '-v');
  await start();
  const removed = await count();
  record('T5', { initial, kept, removed });
  expect([initial, kept, removed]).toEqual(['1', '1', '0']);
});

test('T6: API has a route to internal DB; an unrelated container does not', async () => {
  const { origin } = await start();
  const pg = await inspect(await compose('ps', '-q', 'postgres'));
  const networks = Object.entries(pg.NetworkSettings.Networks);
  expect(networks).toHaveLength(1);
  const [name, { IPAddress }] = networks[0];
  expect(IPAddress).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  const internal = JSON.parse(await docker('network', 'inspect', name))[0].Internal;
  const bindings = pg.HostConfig.PortBindings;
  const ready = (await fetch(origin + '/health/ready')).status;
  const outsider = await run(optimized, 'node', '-e', `
    const socket = require('node:net').connect(5432, '${IPAddress}');
    socket.setTimeout(2000);
    socket.on('connect', () => { console.log('connected'); socket.end(); });
    socket.on('timeout', () => { console.log('timeout'); socket.destroy(); });
    socket.on('error', error => console.log(error.code));
  `);
  record('T6', { internal, bindings, ready, outsider });
  expect(internal).toBe(true);
  expect(Object.keys(bindings || {})).toHaveLength(0);
  expect(ready).toBe(200);
  expect(outsider).toMatch(/^(timeout|EHOSTUNREACH|ENETUNREACH|ECONNREFUSED|ETIMEDOUT)$/);
});

test('T7: fake secret outside build context; ARG/ENV visible in control history', async () => {
  const history = image => docker('history', '--no-trunc', image);
  const unsafe = (await history(naive)).includes(canary);
  const safe = !(await history(optimized)).includes(canary);
  const files = await run(optimized, 'find', '/app');
  // Inspect the filtered context itself without persisting any files in a layer.
  const audit = 'FROM ' + optimized + '\nRUN --mount=type=bind,target=/inputs ' +
    'test ! -e /inputs/.env && test ! -e /inputs/.git && test ! -e /inputs/test && test -e /inputs/package.json\n';
  await command(['build', '--progress=plain', '-f', '-', '.'], audit);
  const filesClean = !files.includes(canary) && !files.includes('/app/.env');
  record('T7', { naiveCanaryVisible: unsafe, optimizedHistoryClean: safe, filesClean, contextClean: true });
  expect([unsafe, safe, filesClean]).toEqual([true, true, true]);
});

test('T8: changing only source reuses dependency layers', async () => {
  fs.appendFileSync(path.join(context, 'app/src/main.ts'), '\n// cache probe ' + randomUUID() + '\n');
  const warm = await build(optimized);
  function cached(step) {
    const match = warm.log.match(step);
    if (!match) throw new Error('Missing BuildKit step ' + step + '\n' + warm.log);
    return warm.log.includes(match[1] + ' CACHED');
  }
  const deps = cached(/^(#\d+) \[deps [^\]]+\] RUN npm ci\s*$/m);
  const runtime = cached(/^(#\d+) \[runtime [^\]]+\] RUN npm ci --omit=dev/m);
  const rebuilt = !cached(/^(#\d+) \[build [^\]]+\] RUN npm run build/m);
  record('T8', { naiveMs: baseline.ms, initialMs: cold.ms, sourceEditMs: warm.ms, deps, runtime, rebuilt });
  expect({ deps, runtime, rebuilt }).toEqual({ deps: true, runtime: true, rebuilt: true });
});
