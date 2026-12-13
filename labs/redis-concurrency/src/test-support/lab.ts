import { fork, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { readConfig, testEnvironment } from '../shared/config';
import { traceChannel, type TraceEvent } from '../shared/trace';
import { createTraceRecorder, scanKeys } from './trace-recorder';

type Overrides = Parameters<typeof testEnvironment>[0];
type Instance = { child: ChildProcess; url: string };

async function launch(env: NodeJS.ProcessEnv): Promise<Instance> {
  const child = fork(resolve(__dirname, '../../dist/api/main.js'), { env: { ...process.env, ...env }, silent: true });
  let output = '';
  child.stderr?.on('data', (s: Buffer) => { output = (output + String(s)).slice(-3800); });
  child.stdout?.resume();
  try {
    const port = await new Promise<number>((ok, fail) => {
      const timeout = setTimeout(() => fail(new Error(`API startup timed out: ${output}`)), 25_000);
      child.once('exit', (code) => { clearTimeout(timeout); fail(new Error(`API exited (${code}): ${output}`)); });
      child.once('error', (err) => { clearTimeout(timeout); fail(err); });
      child.once('message', (msg: { port: number }) => { clearTimeout(timeout); ok(msg.port); });
    });
    return { child, url: `http://127.0.0.1:${port}` };
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((ok) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 4000);
    child.once('exit', () => { clearTimeout(timer); ok(); });
    child.kill();
  });
}

export async function startLab(overrides: Overrides = {}) {
  const containers: StartedTestContainer[] = [];
  const apps: Instance[] = [];
  let pg: Pool | undefined;
  let cache: Redis | undefined;
  async function close() {
    await Promise.all(apps.map(({ child }) => stop(child)));
    await Promise.all([pg?.end(), cache?.quit()]);
    await Promise.all(containers.map((container) => container.stop()));
  }
  try {
    const postgres = await new PostgreSqlContainer('postgres:16-alpine').start();
    containers.push(postgres);
    const red = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379).withWaitStrategy(Wait.forLogMessage('Ready to accept connections')).start();
    containers.push(red);
    const env = {
      ...testEnvironment(overrides),
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: `redis://${red.getHost()}:${red.getMappedPort(6379)}`,
    };
    const config = readConfig(env);
    pg = new Pool({ connectionString: config.databaseUrl, max: 4 });
    cache = new Redis(config.redisUrl, { lazyConnect: true, enableOfflineQueue: false });
    await cache.connect();
    apps.push(await launch(env));
    apps.push(await launch(env));
    const db = pg, redis = cache;
    function request(instance: 0 | 1, path: string, init: RequestInit = {}) {
      const headers = new Headers(init.headers);
      if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      return fetch(apps[instance].url + path, { ...init, headers });
    }
    async function makeRun(): Promise<string> {
      const res = await request(0, '/runs', { method: 'POST' });
      if (res.status !== 201) throw new Error(`Could not create test run: HTTP ${res.status}`);
      return ((await res.json()) as { runId: string }).runId;
    }
    async function assertKeys(): Promise<void> {
      for (const key of await scanKeys(redis, '*')) {
        expect(key).toMatch(/^rc:\{[0-9a-f-]+\}:/);
        const ttl = await redis.pttl(key);
        expect(ttl).not.toBe(-1);
      }
    }
    async function record<T>(fixtureId: string, runId: string, file: string, name: string, run: () => Promise<T>): Promise<T> {
      const recorder = createTraceRecorder({ pool: db, redis, runId, fixtureId, testFile: file, testName: name });
      if (!recorder) return run();
      const sub = redis.duplicate({ lazyConnect: true });
      const channel = traceChannel(runId);
      const barrier = `fixture-end:${randomUUID()}`;
      let drain: (() => void) | undefined;
      let timer: NodeJS.Timeout | undefined;
      sub.on('message', (_channel, payload) => {
        if (payload === barrier) drain?.();
        else recorder.record(JSON.parse(payload) as TraceEvent);
      });
      try {
        await sub.connect();
        await sub.subscribe(channel);
        const result = await run();
        const drained = new Promise<void>((ok, fail) => {
          drain = ok;
          timer = setTimeout(() => fail(new Error('Fixture subscriber barrier timed out')), 5000);
        });
        await redis.publish(channel, barrier);
        await drained;
        await recorder.write();
        return result;
      } finally {
        if (timer) clearTimeout(timer);
        sub.disconnect();
      }
    }
    return { db, redis, config, request, makeRun, assertKeys, record, close };
  } catch (error) {
    await close();
    throw error;
  }
}
