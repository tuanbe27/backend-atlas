import { fork, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { traceChannel, type TraceEvent } from '../shared/trace';
import { topics, snapshotKafka } from '../shared/kafka';
import { startInfrastructure } from './infrastructure';
import { startRecorder } from './trace-recorder';
import { readTopic } from './reader';

export const shop = 'demo.myshopify.com';
export const standby = 200;
export async function until<T>(check: () => Promise<T> | T, label: string, timeout = 45000, poll = 100): Promise<NonNullable<T>> {
  const end = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(poll);
  } while (Date.now() < end);
  throw new Error('Timeout: ' + label);
}
async function stop(p: ChildProcess) {
  if (p.exitCode !== null || p.signalCode !== null) return;
  const done = new Promise<void>(resolve => p.once('exit', () => resolve()));
  p.kill('SIGKILL');
  await done;
}
export async function startHarness(extra: NodeJS.ProcessEnv = {}) {
  const { db, broker, admin, close } = await startInfrastructure();
  const logs: string[] = [];
  const children: ChildProcess[] = [];
  const recorders: Array<() => Promise<void>> = [];
  const events: TraceEvent[] = [];
  const launch = (role: string, instanceId: string, env: NodeJS.ProcessEnv = {}) => {
    const child = fork(resolve(__dirname,'../../dist',role,'main.js'), [], {
      stdio: ['ignore','pipe','pipe','ipc'],
      env: { ...process.env, NODE_ENV:'test', PORT:'0', HOST:'127.0.0.1',
        LAB_MODE:'true', LAB_BUG:'', LAB_FAULT:'', MAX_RUNS:'30', RELAY_STANDBY_POLL_MS:String(standby),
        KAFKA_BROKER:broker, DATABASE_URL:db.options.connectionString, INSTANCE_ID:instanceId, ...extra, ...env },
    });
    children.push(child);
    for (const stream of [child.stdout,child.stderr]) stream?.on('data', buf => logs.push(buf.toString()));
    return child;
  };
  const listener = await db.connect();
  listener.on('notification', ({payload}) => {
    if (!payload) return;
    const event = JSON.parse(payload);
    if (event.runId) events.push(event);
  });
  await listener.query('LISTEN ' + traceChannel);
  const api = launch('api','api');
  let base = '';
  api.on('message', ({port}: {port:number}) => { base = 'http://127.0.0.1:' + port; });
  async function shutdown() {
    await Promise.all(recorders.map(close => close()));
    await Promise.all(children.map(stop));
    listener.release(true);
    await close();
  }
  try { await until(() => {
    if (api.exitCode !== null) throw new Error('API exited: ' + logs.slice(-4).join(''));
    return base;
  }, 'API start'); } catch (e) { await shutdown(); throw e; }
  async function request(path:string, method='GET', body?:unknown, expected = method === 'POST' ? 201 : 200) {
    const response = await fetch(base+path,{ method, headers:{'content-type':'application/json'},
      body:body === undefined ? undefined : JSON.stringify(body), signal:AbortSignal.timeout(20000) });
    const text = await response.text();
    if (response.status !== expected) {
      const snapshotWarnings = logs.filter(line=>line.includes('Kafka admin snapshot unavailable')).slice(-2);
      throw new Error(method+' '+path+': '+response.status+' '+text.slice(0,180)+' '+snapshotWarnings.join(''));
    }
    return text ? JSON.parse(text) : undefined;
  }
  async function run() {
    await Promise.all(children.filter(p => p !== api).map(stop));
    const id: string = (await request('/runs','POST')).runId;
    const root = '/runs/' + id;
    const fault = (fault:string) => request('/__lab'+root+'/faults','POST',{fault});
    const trace = () => events.filter(e => e.runId===id);
    const state = () => request(root+'/state');
    const kafka = () => snapshotKafka(admin,id);
    return {
      id, root, topics: topics(id), fault, trace, state, kafka,
      relay: (name='relay-a', env:NodeJS.ProcessEnv={}) => launch('relay',name,{...env, TEST_RUN_ID:id}),
      projector: (name='projector-a', env:NodeJS.ProcessEnv={}) => launch('projector',name,{...env, TEST_RUN_ID:id}),
      create: async (totalCents=100, orderId?:string):Promise<string> => {
        if (orderId) await fault('next-order-id:'+orderId);
        return (await request(root+'/orders','POST',{shop,totalCents})).orderId;
      },
      patch: (orderId:string, totalCents:number) => request(root+'/orders/'+orderId,'PATCH',{totalCents}),
      remove: (orderId:string) => request(root+'/orders/'+orderId,'DELETE'),
      read: (topic=topics(id).orders) => readTopic(broker,admin,topic),
      async capture(fixtureId:string, file:string) {
        const recorder = await startRecorder(db,broker,id,fixtureId,'src/'+file,expect.getState().currentTestName!);
        if (recorder) recorders.push(recorder.close);
        return async () => { if (recorder) await recorder.finish(); };
      },
    };
  }
  return { db, broker, admin, logs, base, events, request, run, shutdown };
}
export type Harness = Awaited<ReturnType<typeof startHarness>>;
export type Run = Awaited<ReturnType<Harness['run']>>;
