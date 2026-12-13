import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool, type PoolClient } from 'pg';
import { assertNoSyntheticToken, traceChannel } from '../shared/trace';
import { startRecorder } from './trace-recorder';

export type ApiServer = {url:string; providerUrl:string; stop:()=>Promise<void>};
type FakeStats = { byShop: Record<string, {exchangeCalls:number; replays:number; refreshCalls:number; distinctRefreshTokens:number; validTokens:number}> };
type Evidence = {
  fixtures: string[]; closers: Array<() => Promise<void>>; events: string[]; logs: string[];
  secrets: string[];
};
const evidence = new WeakMap<Pool, Evidence>();
const cwd = resolve(__dirname, '../..');
const loopback = (port: number) => 'http://127.0.0.1:' + port;
function launch(script: string, env: NodeJS.ProcessEnv, log: string[]) {
  const child = fork(resolve(cwd, 'dist', script), [], { cwd, env, stdio: ['ignore','pipe','pipe','ipc'] });
  child.stdout?.setEncoding('utf8').on('data', (s: string) => log.push(s));
  child.stderr?.setEncoding('utf8').on('data', (s: string) => log.push(s));
  return child;
}
function receive<T>(p: ChildProcess, matches: (value: unknown) => value is T) {
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); p.off('message', message); p.off('exit', exit); p.off('error', error); };
    const fail = (reason: string) => { cleanup(); reject(new Error(reason)); };
    const timer = setTimeout(() => fail('Lab child message timeout'), 20_000);
    const message = (value: unknown) => { if (matches(value)) { cleanup(); resolve(value); } };
    const exit = (code: number | null) => fail('Lab child exited before ready (' + code + ')');
    const error = () => fail('Lab child startup failed');
    p.on('message', message).once('exit', exit).once('error', error);
  });
}
async function stopProcess(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const deadline = setTimeout(() => { child.kill('SIGKILL'); }, 2500);
    child.once('exit', () => { clearTimeout(deadline); resolve(); });
    child.kill();
  });
}
export async function capture(pool: Pool, runId: string, id: string, file: string, name: string) {
  if (!process.env.TRACE_EXPORT_DIR) return async () => {};
  const recorder = await startRecorder(pool, runId, id, file, name);
  if (!recorder) throw new Error('Recorder not available');
  evidence.get(pool)?.closers.push(recorder.close);
  return async () => { const path = await recorder.finish(); evidence.get(pool)?.fixtures.push(path); };
}
export async function startHarness(fakeOverrides: NodeJS.ProcessEnv = {}) {
  const postgres = await new PostgreSqlContainer('postgres:16-alpine').start();
  const pool = new Pool({ connectionString: postgres.getConnectionUri() });
  const env = {
    ...process.env, NODE_ENV:'test', LAB_MODE:'true', LAB_BUG:'',
    HOST:'127.0.0.1', PORT:'0', PROVIDER_PORT:'0', FAKE_PORT:'0',
    DATABASE_URL: postgres.getConnectionUri(),
    TOKEN_ENC_KEY: randomBytes(32).toString('base64'),
    PROVIDER_HMAC_SECRET: randomBytes(32).toString('base64'),
    SHOPIFY_CLIENT_ID: 'synthetic-lab-client',
    SHOPIFY_CLIENT_SECRET: randomBytes(32).toString('hex'),
    ACCESS_TTL_S:'120', REFRESH_TTL_S:'900',
    REFRESH_SKEW_MS:'200', SHOPIFY_TIMEOUT_MS:'2000', REFRESH_LOCK_TIMEOUT_MS:'5000',
    FLAG_CACHE_MS:'200', RECOVERY_WINDOW_MS:'60000', LEGACY_RETAIN_MS:'30000',
  };
  const ev: Evidence = { fixtures:[], closers:[], logs:[], events:[], secrets:[env.TOKEN_ENC_KEY,env.PROVIDER_HMAC_SECRET,env.SHOPIFY_CLIENT_SECRET] };
  evidence.set(pool, ev);
  let fake: ChildProcess | undefined;
  let listener: PoolClient | undefined;
  const children: ChildProcess[] = [];
  let stopped = false;
  try {
    listener = await pool.connect();
    listener.on('notification', ({payload}) => { if (payload) ev.events.push(payload); });
    await listener.query('LISTEN ' + traceChannel);
    fake = launch('fake-shopify/main.js', { ...env, ...fakeOverrides }, ev.logs);
    const ready = await receive(fake, (m):m is {fakePort:number} =>
      !!m && typeof (m as {fakePort?: number}).fakePort === 'number');
    const fakeUrl = loopback(ready.fakePort);
    const effective = { ...env, SHOPIFY_BASE_URL: fakeUrl };
    const getTokens = async () => {
      const result = receive(fake!, (m):m is {tokens:string[]} =>
        !!m && Array.isArray((m as {tokens?: string[]}).tokens));
      fake!.send('test-token-inventory');
      return (await result).tokens;
    };
    async function assertEvidence(additional: string[] = []) {
      const tokens = fakeOverrides.LAB_MODE === 'false' ? [] : await getTokens();
      const all = ev.logs.join('') + '\n' + ev.events.join('\n') + '\n' +
        (await Promise.all(ev.fixtures.map(path => readFile(path,'utf8')))).join('\n');
      assertNoSyntheticToken(all);
      if ([...tokens, ...ev.secrets, ...additional].some(value => all.includes(value))) throw new Error('Sensitive data in lab evidence');
      return { tokenCount: tokens.length, eventCount: ev.events.length, logCount: ev.logs.length };
    }
    return {
      pool, env: effective, fakeUrl, assertEvidence,
      async startApi(overrides: NodeJS.ProcessEnv = {}): Promise<ApiServer> {
        const p = launch('api/main.js', { ...effective, ...overrides }, ev.logs);
        children.push(p);
        const {apiPort,providerPort} = await receive(p, (v): v is {apiPort:number;providerPort:number} =>
          !!v && typeof (v as {apiPort?:number}).apiPort === 'number' && typeof (v as {providerPort?:number}).providerPort === 'number');
        return {url:loopback(apiPort), providerUrl:loopback(providerPort), stop:()=>stopProcess(p)};
      },
      async createRun(api: ApiServer, shopCount = 20) {
        const res = await fetch(api.url+'/runs', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({shopCount})});
        if (res.status !== 201) throw new Error('Run creation failed with status '+res.status);
        return await res.json() as {runId:string; shops:string[]};
      },
      async stats(runId: string) {
        const res = await fetch(fakeUrl+'/__lab/runs/'+runId+'/stats');
        if (!res.ok) throw new Error('Fake stats unavailable: '+res.status);
        return await res.json() as FakeStats;
      },
      async stop() {
        if (stopped) return;
        stopped = true;
        try {
          await Promise.all(children.map(stopProcess));
          await assertEvidence();
        } finally {
          await Promise.all(ev.closers.map(close=>close()));
          await stopProcess(fake!);
          listener!.release(true);
          await pool.end();
          await postgres.stop();
        }
      },
    };
  } catch (err) {
    if (fake) await stopProcess(fake);
    listener?.release(true);
    await pool.end();
    await postgres.stop();
    throw err;
  }
}
