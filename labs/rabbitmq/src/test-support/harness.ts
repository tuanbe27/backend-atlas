import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { connectRabbit, type topology } from '../shared/rabbit';

export const rabbitImage = 'rabbitmq:4.2.9-management@sha256:576aeaa75079aaa056cbec02de01327105d9c4dac6ab5281fc837993d0dacc20';
const name = 'atlas';
const pass = 'atlas-test';
const children = new Set<ChildProcess>();

export async function eventually<T>(op: () => Promise<T | null | false | undefined>, ms = 30000): Promise<T> {
  const until = Date.now() + ms;
  let last: unknown;
  while (Date.now() < until) {
    try {
      const result = await op();
      if (result) return result;
    } catch (error) { last=error; }
    await delay(100);
  }
  throw new Error('Timed out waiting for condition', { cause:last });
}

export async function stop(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child,'exit');
  child.kill(signal);
  const fallback = setTimeout(() => child.kill('SIGKILL'),5000);
  try { await exited; } finally { clearTimeout(fallback); }
}

export async function startLab() {
  const pg: StartedPostgreSqlContainer = await new PostgreSqlContainer('postgres:16-alpine').start();
  let rabbit: StartedTestContainer;
  try {
    rabbit = await new GenericContainer(rabbitImage).withExposedPorts(5672,15672)
      .withEnvironment({ RABBITMQ_DEFAULT_USER:name,RABBITMQ_DEFAULT_PASS:pass,
        RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS:'+S 2:2' })
      .withWaitStrategy(Wait.forLogMessage(/Server startup complete/)).withStartupTimeout(120000).start();
  } catch (e) { await pg.stop(); throw e; }
  const host = rabbit.getHost();
  const amqp = 'amqp://'+name+':'+pass+'@'+host+':'+rabbit.getMappedPort(5672);
  const env = {
    DATABASE_URL:pg.getConnectionUri(), AMQP_URL:amqp,
    RABBIT_MANAGEMENT_URL:'http://'+host+':'+rabbit.getMappedPort(15672),
    RABBIT_USERNAME:name, RABBIT_PASSWORD:pass, LAB_MODE:'true', PORT:'0', LOG_LEVEL:'warn',
  };
  const pool = new Pool({ connectionString:env.DATABASE_URL });

  function spawn(kind:'api'|'consumer', overrides:NodeJS.ProcessEnv={}) {
    const child = fork(resolve('dist',kind,'main.js'),[],{
      env:{...process.env,...env,INSTANCE_ID:kind==='api'?'api':'consumer-a',...overrides},
      stdio:['ignore','pipe','pipe','ipc'],
    });
    const lines: string[] = [];
    children.add(child);
    for (const stream of [child.stdout,child.stderr]) stream?.on('data',buf=>lines.push(buf.toString()));
    child.once('exit',()=>children.delete(child));
    return {child, lines};
  }

  async function api(overrides:NodeJS.ProcessEnv={}) {
    const {child,lines} = spawn('api',overrides);
    let port = 0;
    child.on('message', message => {
      if (message && typeof message==='object' && 'port' in message && typeof message.port==='number') {
        port = message.port;
      }
    });
    await eventually(async()=>port||false,20000).catch(e=>{
      throw Error('Lab API did not start: '+lines.join('').slice(-1000),{cause:e});
    });
    const url = 'http://127.0.0.1:'+port;
    return {child,url,lines};
  }

  async function end() {
    await Promise.all([...children].map(child=>stop(child)));
    await pool.end();
    await Promise.allSettled([rabbit.stop(),pg.stop()]);
  }

  return {pool,api,spawn,end,amqp,admin:()=>connectRabbit(amqp),rabbit,management:env.RABBIT_MANAGEMENT_URL};
}

export type Lab = Awaited<ReturnType<typeof startLab>>;
export type Topology = ReturnType<typeof topology>;

export async function post(base: string, path: string, data: unknown = {}) {
  return fetch(base+path,{ method:'POST', headers:{ 'Content-Type':'application/json' },
    body:JSON.stringify(data), signal:AbortSignal.timeout(20000) });
}

export async function createRun(base:string):Promise<string> {
  const response = await post(base,'/runs');
  if (response.status !== 201) throw Error('Could not create run: '+response.status);
  return ((await response.json()) as {runId:string}).runId;
}
export async function publish(base:string, runId:string, routingKey='order.created.email',
  messageId=randomUUID(),exchange='notify',payload:Record<string,unknown>={}) {
  return post(base,'/runs/'+runId+'/notify',{routingKey,exchange,messageId,payload});
}
