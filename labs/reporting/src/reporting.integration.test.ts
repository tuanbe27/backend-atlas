import { randomUUID } from 'node:crypto';
import { type OrderEvent } from './shared/events';
import { shop, startHarness, until, type Harness, type Run } from './test-support/harness';

let h:Harness;
beforeAll(async()=>{ h=await startHarness(); });
afterAll(async()=>{ await h?.shutdown(); });

const file = 'reporting.integration.test.ts';
const base = Date.UTC(2026,0,2,8);
const timestamp = (minute:number)=>new Date(base+minute*60000).toISOString();
function event(orderId:string,version=1,totalCents=100,minute=0,cancelled=false,domain=shop):OrderEvent {
  return {eventId:randomUUID(),orderId,shop:domain,version,occurredAt:timestamp(minute),
    type:cancelled?'order.cancelled':version===1?'order.created':'order.updated',
    data:{totalCents,status:cancelled?'cancelled':'open'}};
}
async function seen(r:Run,type:string,count=1,timeout=45000) {
  try { await until(()=>r.trace().filter(e=>e.type===type).length>=count,type+' x '+count,timeout); }
  catch (err) { console.log(r.trace().slice(-4),h.logs.slice(-4)); throw err; }
}
async function all(r:Run,n:number) {
  await seen(r,'offset_committed',n,90000);
  const state = await r.state();
  expect(state.lag).toBe(0);
  return state;
}

// Independent oracle: retain the latest complete snapshot per order, then
// sum from scratch. In particular, do not reproduce the production deltas.
function oracle(events:OrderEvent[]) {
  const orders = new Map<string,OrderEvent[]>();
  for (const e of events) orders.set(e.orderId,[...orders.get(e.orderId)??[],e]);
  const totals = new Map<string,number[]>();
  for (const history of orders.values()) {
    history.sort((a,b)=>a.version-b.version);
    const first=history[0], last=history.at(-1)!;
    const key = first.shop+'/'+first.occurredAt.slice(0,13);
    const pair = totals.get(key) ?? [0,0];
    if (last.type!=='order.cancelled') { pair[0]++; pair[1]+=last.data.totalCents; }
    totals.set(key,pair);
  }
  return Object.fromEntries(totals);
}
async function actual(r:Run) {
  const {buckets} = await r.report();
  return Object.fromEntries(buckets.map((b:{shop:string;bucket_hour:string;order_count:number;gross_cents:string})=>
    [b.shop+'/'+b.bucket_hour.slice(0,13),[b.order_count,Number(b.gross_cents)]]));
}

it('T1: crash after DB commit and duplicate delivery count an order once', async()=>{
  const r = await h.run();
  const finish = await r.capture('rp-dedup',file);
  const e = event(randomUUID());
  await r.fault('consumer-crash-after-db');
  const worker = r.consumer();
  await r.send(e,e);
  await until(()=>worker.exitCode!==null,'consumer crash');
  expect(worker.exitCode).toBe(71);
  const before = await r.state();
  const partition=before.consumer_offsets[0].partition;
  expect(before.consumer_offsets[0].next_offset).toBe(1);
  expect(before.kafka.group.committed[partition].offset).toBeNull();
  r.consumer();
  const after = await all(r,2);
  expect(after.raw_count).toBe(1);
  expect(after.metrics.duplicate_skipped).toBe(2);
  expect(after.shop_hourly).toMatchObject([{gross_cents:100,order_count:1}]);
  expect(after.kafka.group.committed[partition].offset).toBe(2);
  expect((await r.read()).map(m=>m.headers['event-id'])).toEqual([e.eventId,e.eventId]);
  await finish();
});

it('T2: 500 seeded snapshots across twenty shops and six hours equal independent recomputation',async()=>{
  const r = await h.run();
  let seed = 240621;
  console.log('T2 seed',seed);
  function rand(n:number) {
    seed=(1664525*seed+1013904223)>>>0;
    return Math.floor(seed*n/4294967296);
  }
  const events:OrderEvent[]=[];
  for (let i=0;i<200;i++) {
    const id='00000000-0000-4000-8000-'+i.toString(16).padStart(12,'0');
    const domain='store'+(i%20)+'.example.test';
    const minute=rand(358);
    for (let v=1;v<=(i%2?2:3);v++) {
      const e = event(id,v,rand(10000),minute+v-1,v===3,domain);
      e.eventId='10000000-0000-4000-8000-'+events.length.toString(16).padStart(12,'0');
      events.push(e);
    }
  }
  r.consumer();
  await r.send(...events);
  const state = await all(r,500);
  expect(state.raw_count).toBe(500);
  expect(state.consumer_offsets).toHaveLength(3);
  expect(state.metrics.aggregate_updated).toBe(500);
  expect(await actual(r)).toEqual(oracle(events));
  const messages = await r.read();
  expect(messages).toHaveLength(500);
  expect(new Set(messages.map(m=>m.partition)).size).toBe(3);
  const times=messages.map(m=>JSON.parse(m.value!).occurredAt);
  expect(times.some((t,i)=>i>0 && times[i-1]>t)).toBe(true);
});

it('T3: a previous-hour update within allowed lateness keeps the bucket open',async()=>{
  const r=await h.run(), id=randomUUID();
  r.consumer();
  await r.send(event(id),event(id,2,135,69),event(id,3,105,50));
  const s=await all(r,3);
  expect(s.metrics.late_applied).toBe(0);
  expect(s.shop_hourly).toMatchObject([{gross_cents:105,finalized:false,revision:1}]);
  expect((await r.report()).buckets[0].bucket_hour).toBe(timestamp(0));
});

async function finalize(r:Run,id:string) {
  await r.send(event(id),event(id,2,135,69));
  await seen(r,'offset_committed',2);
  expect((await r.report()).buckets[0]).toMatchObject({gross_cents:'135',finalized:false});
  // A second order advances the watermark exactly to the first hour boundary.
  await r.send(event(randomUUID(),1,50,70));
  await seen(r,'bucket_finalized');
}
it('T4: watermark closes the bucket and late corrections append a new warehouse revision',async()=>{
  const r=await h.run(),id=randomUUID();
  const finish=await r.capture('rp-late',file);
  r.consumer(); r.exporter();
  await finalize(r,id);
  await seen(r,'batch_exported');
  await r.send(event(id,3,170,50));
  await seen(r,'offset_committed',4);
  const corrected=await r.state();
  expect(corrected.late_events).toMatchObject([{revision:2}]);
  expect(corrected.metrics.late_applied).toBe(1);
  await seen(r,'batch_exported',2);
  const s=await r.state();
  expect(s['warehouse.shop_hourly_v']).toMatchObject([{gross_cents:135,revision:1},{gross_cents:170,revision:2}]);
  expect(new Set(s['warehouse.shop_hourly_v'].map((b:{batch_id:string})=>b.batch_id)).size).toBe(2);
  expect((await h.db.query('SELECT * FROM warehouse.shop_hourly_latest WHERE run_id=$1',[r.id])).rows)
    .toMatchObject([{gross_cents:'170',revision:2}]);
  expect(s.shop_hourly[0]).toMatchObject({revision:2,finalized:true,restatement:false});
  await finish();
});

it('T5: exporter restart replays an uncheckpointed load exactly once',async()=>{
  const r=await h.run();
  const finish=await r.capture('rp-export-replay',file);
  await r.fault('export-crash-after-write');
  r.consumer();
  const exp=r.exporter();
  await finalize(r,randomUUID());
  await until(()=>exp.exitCode!==null,'exporter crash');
  expect(exp.exitCode).toBe(72);
  const before=(await h.db.query('SELECT * FROM batches WHERE run_id=$1',[r.id])).rows[0];
  expect(before.checkpoint_at).toBeNull();
  expect((await r.state())['warehouse.shop_hourly_v']).toMatchObject([{batch_id:before.batch_id}]);
  r.exporter();
  await until(async()=>!!(await h.db.query('SELECT checkpoint_at FROM batches WHERE batch_id=$1',[before.batch_id]))
    .rows[0].checkpoint_at,'checkpoint');
  const s=await r.state();
  expect(s['warehouse.shop_hourly_v']).toHaveLength(1);
  expect(s.metrics.batch_replayed).toBe(1);
  await finish();
});

it('T6: five missing messages are backfilled through the very same inbox',async()=>{
  const r=await h.run(),id=randomUUID();
  const finish=await r.capture('rp-gap-backfill',file);
  const series=Array.from({length:7},(_,i)=>event(id,i+1,100+7*i,i));
  r.consumer();
  await r.send(series[0]);
  await seen(r,'offset_committed');
  await r.fault('skip-messages:5');
  await r.send(...series.slice(1));
  await seen(r,'event_pending');
  await seen(r,'gap_detected',1,16000);
  await seen(r,'backfill_completed');
  const s=await all(r,7);
  expect(s.pending_events).toEqual([]);
  expect(s.gaps).toEqual([]);
  expect(s.raw_count).toBe(7);
  expect(s.metrics.duplicate_skipped).toBeGreaterThan(0);
  expect(s.metrics.pending_released).toBe(1);
  expect(s.kafka.backfill.committed.some((c:{offset:number})=>c.offset===7)).toBe(true);
  expect(await actual(r)).toEqual(oracle(series));
  await finish();
});

it('T7: missing offsets beyond Kafka retention mark the affected report incomplete',async()=>{
  const r=await h.run('topic-retention-ms:2000'),id=randomUUID();
  // Ensure the consumer cannot repair a gap while Kafka still has the record.
  // Retention is asynchronous, so its completion must precede recovery.
  const live=r.consumer({GAP_TIMEOUT:'300000'});
  // Do not start the short retention clock while the consumer is still joining.
  await until(async()=>(await r.kafka()).group.members.some(m=>m.partitions.length===3),'T7 assignment');
  await r.send(event(id));
  await seen(r,'offset_committed');
  await r.fault('skip-messages:1');
  await r.send(event(id,2,180,10));
  await seen(r,'offset_committed',2);
  const {rows:[gap]}=await h.db.query('SELECT * FROM gaps WHERE run_id=$1',[r.id]);
  // A subsequent append rolls the segment. Wait for a real broker low offset,
  // not a simulated retention exception or a fixed delay instead of a check.
  await until(()=>Date.now()>gap.from_ts.getTime()+300,'segment roll time');
  await r.send(event(id,3,200,20));
  await seen(r,'event_pending');
  await seen(r,'offset_committed',3);
  live.kill('SIGTERM');
  await until(()=>live.exitCode!==null,'consumer drains before retention');
  expect(live.exitCode).toBe(0);
  await until(async()=>(await h.admin.fetchTopicOffsets(r.topics.orders))
    .some(e=>e.partition===gap.partition && Number(e.low)>Number(gap.first_offset)),'Kafka removed missing record',90000,300);
  expect(r.trace().some(e=>e.type==='backfill_completed')).toBe(false);
  r.consumer();
  await seen(r,'gap_unrecoverable');
  const err=r.trace().find(e=>e.type==='gap_unrecoverable')!;
  expect(Date.parse(String(err.to))).toBeGreaterThan(Date.parse(String(err.from)));
  expect((await r.report()).buckets).toMatchObject([{complete:false,gross_cents:'100'}]);
  expect((await r.state()).pending_events).toHaveLength(1);
});

it('T8: v3 waits for v2; a stale version cannot overwrite v3',async()=>{
  const r=await h.run(),id=randomUUID();
  const finish=await r.capture('rp-out-of-order',file);
  r.consumer({GAP_TIMEOUT:'30000'});
  await r.send(event(id),event(id,3,300));
  const mid=await all(r,2);
  expect(mid.pending_events).toMatchObject([{version:3}]);
  expect(mid.order_state).toMatchObject([{version:1}]);
  await r.send(event(id,2,200),event(id,2,999));
  const end=await all(r,4);
  expect(end.pending_events).toEqual([]);
  expect(end.metrics).toMatchObject({pending_released:1,stale_skipped:1});
  expect(end.order_state).toMatchObject([{version:3,total_cents:300}]);
  expect(end.shop_hourly).toMatchObject([{gross_cents:300,order_count:1}]);
  expect(r.trace().filter(e=>e.type==='aggregate_updated').map(e=>e.version)).toEqual([1,2,3]);
  await finish();
});

it('T9: dropping a complete old raw chunk preserves current rows, inbox and totals',async()=>{
  const r=await h.run(),id=randomUUID();
  const old=event(id,1,100,-14*1440);
  r.consumer();
  await r.send(old,event(randomUUID()));
  await all(r,2);
  const chunks = await h.db.query("SELECT drop_chunks('order_events',older_than=>$1::timestamptz)",[timestamp(-7*1440)]);
  expect(chunks.rowCount).toBeGreaterThan(0);
  await r.send(old);
  const after=await all(r,3);
  expect(after.raw_count).toBe(1);
  expect(after.metrics.duplicate_skipped).toBe(1);
  expect(after.shop_hourly).toHaveLength(2);
  expect(after.order_state).toHaveLength(2);
});
