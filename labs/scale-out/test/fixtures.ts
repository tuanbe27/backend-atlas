import { ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { GenericContainer, Network, Wait } from 'testcontainers';
import { roundRobin } from '../src/proxy';

export const before = process.env.LAB18_BEFORE === '1';
const root = resolve(__dirname, '..');
type DockerOptions = {
  PortBindings?: Record<string, { HostPort: string; HostIp?: string }[]>;
  PidsLimit?: number;
  LogConfig?: { Type: string; Config: Record<string, string> };
};
function isolate(config: DockerOptions) {
  config.PidsLimit = 128;
  config.LogConfig = { Type: 'json-file', Config: { 'max-size': '1m', 'max-file': '2' } };
  for (const bindings of Object.values(config.PortBindings ?? {})) {
    for (const binding of bindings) binding.HostIp = '127.0.0.1';
  }
}

class LabContainer extends GenericContainer {
  protected override async beforeContainerCreated() { isolate(this.hostConfig); }
}

class LabPostgres extends PostgreSqlContainer {
  protected override async beforeContainerCreated() { isolate(this.hostConfig); }
}

export const suiteCleanups: Array<() => unknown> = [];
const cleanups: Array<() => unknown> = [];

async function cleanup(items: Array<() => unknown>) {
  const errors: unknown[] = [];
  for (const dispose of items.splice(0).reverse()) {
    try { await dispose(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'fixture cleanup');
}
afterEach(async () => cleanup(cleanups));
afterAll(async () => cleanup(suiteCleanups));

export async function eventually<T>(fn: () => Promise<T>, accept: (v: T) => boolean, timeout = 10000) {
  const deadline = Date.now() + timeout;
  let value = await fn();
  while (!accept(value) && Date.now() < deadline) {
    await delay(20);
    value = await fn();
  }
  return value;
}

export async function infrastructure() {
  const network = await new Network().start();
  suiteCleanups.push(() => network.stop());
  const redisContainer = await new LabContainer('redis:7-alpine')
    .withResourcesQuota({ memory: 0.125, cpu: 0.5 })
    .withNetwork(network).withNetworkAliases('scale-redis')
    .withExposedPorts(6379).withHealthCheck({
      test: ['CMD', 'redis-cli', 'ping'], interval: 250, timeout: 1000, retries: 24, startPeriod: 0,
    }).withWaitStrategy(Wait.forHealthCheck()).start();
  suiteCleanups.push(() => redisContainer.stop());
  const postgres = await new LabPostgres('postgres:16-alpine')
    .withResourcesQuota({ memory: 0.375, cpu: 1 })
    .withNetwork(network).withNetworkAliases('scale-pg').start();
  suiteCleanups.push(() => postgres.stop());
  const redisUrl = 'redis://' + redisContainer.getHost() + ':' + redisContainer.getMappedPort(6379);
  const databaseUrl = postgres.getConnectionUri();
  const redis = new Redis(redisUrl);
  suiteCleanups.push(() => redis.disconnect());
  const pg = new Pool({ connectionString: databaseUrl, max: 2 });
  suiteCleanups.push(() => pg.end());
  await pg.query(`
    CREATE TABLE lab18_prices(sku text PRIMARY KEY, price int NOT NULL);
    CREATE TABLE lab18_reports(slot text PRIMARY KEY, instance text NOT NULL);
    CREATE TABLE lab18_reports_before(slot text NOT NULL, instance text NOT NULL);
  `);
  return { network, databaseUrl, redisUrl, redis, pg, internalDb: databaseUrl.replace(new URL(databaseUrl).host, 'scale-pg:5432') };
}

export type Infrastructure = Awaited<ReturnType<typeof infrastructure>>;

export async function proxy(origins: Array<string | null>, probe: 'live' | 'ready' | null = null) {
  const result = await roundRobin(origins, probe);
  cleanups.push(result.close);
  return result.url;
}

export async function call(url: string, options: { method?: 'POST'; body?: object; timeoutMs?: number } = {}) {
  const response = await fetch(url, {
    method: options.method, headers: options.body ? { 'content-type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined, signal: AbortSignal.timeout(options.timeoutMs ?? 10000),
  });
  const source = await response.text();
  const data = source ? JSON.parse(source) : null;
  return { status: response.status, data, upstream: response.headers.get('x-lab-upstream') };
}

type IPC = { type: string; slot?: string; gate?: string; state?: string; port?: number; error?: string };

async function terminate(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  child.kill('SIGKILL');
  await done;
}

export async function fleet(infra: Infrastructure, count: number, specialDatabase?: string) {
  const disk = await mkdtemp(join(tmpdir(), 'atlas-scale-out-'));
  cleanups.push(() => rm(disk, { recursive: true, force: true }));
  async function processAt(index: number) {
    const child = fork(resolve(root, 'dist/src/instance.js'), [], {
      env: {
        ...process.env, LAB18_FIXTURE: '1', LAB18_FIXTURE_BEFORE: before ? '1' : '0',
        LAB18_PG: infra.databaseUrl, LAB18_REDIS: infra.redisUrl,
        LAB18_HEALTH_PG: index === 2 ? specialDatabase ?? infra.databaseUrl : infra.databaseUrl,
        LAB18_INSTANCE: String(index), LAB18_PORT: '0', LAB18_BIND: '127.0.0.1',
        LAB18_PRIVATE_ROOT: join(disk, 'private-' + index), LAB18_SHARED_ROOT: join(disk, 'shared'),
      },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    cleanups.push(() => terminate(child));
    const messages: IPC[] = [];
    let stderr = '';
    child.stderr?.on('data', data => { stderr += data.toString(); });
    child.on('message', (message: IPC) => messages.push(message));
    child.on('error', error => { stderr += String(error); });
    const awaitMessage = async (match: (message: IPC) => boolean) => {
      const result = await eventually(async () => {
        const index = messages.findIndex(match);
        if (index >= 0) return messages.splice(index, 1)[0];
        const failure = messages.find(message => message.type === 'error');
        if (failure || stderr || child.exitCode !== null || child.signalCode !== null) {
          throw Error('origin ' + child.pid + ': ' + (failure?.error ?? (stderr || 'process exited')));
        }
        return undefined;
      }, Boolean);
      if (!result) throw Error('origin IPC timed out');
      return result;
    };
    const start = await awaitMessage(m => m.type === 'listening');
    return { url: 'http://127.0.0.1:' + start.port, child, awaitMessage, kill: () => terminate(child) };
  }
  const instances = await Promise.all(Array.from({ length: count }, (_, index) => processAt(index)));
  return { instances, processAt };
}

export async function databaseToStop() {
  const pg = await new LabPostgres('postgres:16-alpine')
    .withResourcesQuota({ memory: 0.375, cpu: 1 }).start();
  let stopped = false;
  const stop = async () => { if (!stopped) { await pg.stop(); stopped = true; } };
  cleanups.push(stop);
  return { url: pg.getConnectionUri(), stop };
}

export async function meteredFleet(infra: Infrastructure) {
  const origins = await Promise.all([0, 1, 2].map(async index => {
    const container = await new LabContainer('node:24-alpine')
      .withResourcesQuota({ memory: 0.25, cpu: 0.5 })
      .withNetwork(infra.network).withExposedPorts(3018)
      .withBindMounts([{ source: root, target: '/lab', mode: 'ro' }])
      .withEnvironment({
        LAB18_FIXTURE: '1', LAB18_FIXTURE_BEFORE: '0', LAB18_PORT: '3018', LAB18_BIND: '0.0.0.0',
        LAB18_INSTANCE: 'metered-' + index, LAB18_PG: infra.internalDb, LAB18_REDIS: 'redis://scale-redis:6379',
        LAB18_PRIVATE_ROOT: '/tmp/private', LAB18_SHARED_ROOT: '/tmp/shared',
      }).withCommand(['node', '/lab/dist/src/instance.js'])
      .withWaitStrategy(Wait.forHttp('/ready', 3018)).start();
    cleanups.push(() => container.stop());
    return 'http://' + container.getHost() + ':' + container.getMappedPort(3018);
  }));
  return origins;
}

export function record(id: string, fields: object) {
  console.log('OBSERVED ' + JSON.stringify({ id, ...fields }));
}
