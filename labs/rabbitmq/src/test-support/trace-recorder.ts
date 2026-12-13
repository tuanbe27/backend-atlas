import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { traceChannel, type TraceEvent } from '../shared/trace-protocol';
import { queueSnapshot } from '../shared/rabbit';
import { eventually } from './harness';

const banned = /(?:amqps?|postgres(?:ql)?):\/\/|authorization:|rabbitmq_default_pass/i;
export function assertSafe(text: string) {
  if (banned.test(text)) throw new Error('Possible credential in recorded data');
}

export async function record(pool: Pool, management: string, runId: string, fixtureId: string, testName: string) {
  const dir = process.env.TRACE_EXPORT_DIR;
  if (dir && !/^rq-[a-z0-9-]+$/.test(fixtureId)) throw new Error('Invalid fixture ID');
  const sub = await pool.connect();
  const mark = JSON.stringify({ traceBarrier:randomUUID() });
  const observed: TraceEvent[] = [];
  const steps: unknown[] = [];
  let drain = Promise.resolve();
  let failure: unknown;
  let atBarrier: (()=>void) | undefined;
  let closed = false;
  const listen = ({payload}:{payload?:string}) => {
    if (!payload) return;
    if (payload===mark) { atBarrier?.(); return; }
    const event = JSON.parse(payload) as TraceEvent;
    if (event.runId!==runId) return;
    observed.push(event);
    if (!dir) return;
    drain=drain.then(async()=>{
      if (failure) return;
      const inbox=(await pool.query('SELECT * FROM processed_messages WHERE run_id=$1 ORDER BY queue_name,message_id',[runId])).rows;
      const {rows} = await pool.query('SELECT * FROM notifications_sent WHERE run_id=$1 ORDER BY id',[runId]);
      const metrics=(await pool.query('SELECT * FROM rabbit_metrics WHERE run_id=$1',[runId])).rows[0];
      const rabbit=await eventually(()=>queueSnapshot(management,'atlas','atlas-test',runId),20000);
      steps.push({event,db:{processed_messages:inbox,notifications_sent:rows,rabbit_metrics:[metrics]},metrics,rabbit});
    }).catch(error=>{failure=error;});
  };
  sub.on('notification',listen);
  try { await sub.query('LISTEN '+traceChannel); } catch(e) {sub.release(true);throw e;}
  async function close() {
    if (closed) return;
    closed=true;
    sub.off('notification',listen);
    try { await sub.query('UNLISTEN '+traceChannel);sub.release(); }
    catch {sub.release(true);}
    await drain;
  }
  return {
    observed,close,
    async finish() {
      let timer:NodeJS.Timeout|undefined;
      try {
        const received = new Promise<void>((done,fail)=>{
          atBarrier=done;timer=setTimeout(()=>fail(Error('Trace drain timed out')),5000);
        });
        await Promise.all([received,pool.query('SELECT pg_notify($1,$2)',[traceChannel,mark])]);
        await drain;
        if (failure) throw failure;
        if (!dir) return;
        if (!steps.length) throw Error('No RabbitMQ events recorded');
        const gitSha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
        const env=process.env;
        const ciRunUrl=env.GITHUB_ACTIONS==='true'&&env.GITHUB_SERVER_URL&&env.GITHUB_REPOSITORY&&env.GITHUB_RUN_ID
          ? env.GITHUB_SERVER_URL+'/'+env.GITHUB_REPOSITORY+'/actions/runs/'+env.GITHUB_RUN_ID : null;
        const json=JSON.stringify({schemaVersion:1,lab:'rabbitmq',fixtureId,gitSha,ciRunUrl,runId,
          test:{file:'labs/rabbitmq/src/rabbitmq.integration.test.ts',name:testName},
          snapshotTiming:'read-after-event-received; broker management counters are sampled asynchronously',
          recordedAt:new Date().toISOString(), steps},null,2)+'\n';
        assertSafe(json);
        if (Buffer.byteLength(json)>2_000_000) throw Error('Fixture exceeds 2 MB');
        await mkdir(dir,{recursive:true});
        await writeFile(resolve(dir,fixtureId+'.json'),json);
      } finally {
        if (timer) clearTimeout(timer);
        await close();
      }
    },
  };
}
