import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRun, eventually, post, publish, startLab, stop, type Lab } from './test-support/harness';
import { deliveryLimit, maxAttempts, retryDelays, topology } from './shared/rabbit';
import { record } from './test-support/trace-recorder';
import { notify } from './shared/trace-protocol';
import { execFileSync } from 'node:child_process';

let lab: Lab;
let base: string;

beforeAll(async () => {
  lab = await startLab();
  base = (await lab.api()).url;
});
afterAll(async () => { await lab?.end(); });

async function stats(runId: string) {
  const { rows } = await lab.pool.query('SELECT * FROM rabbit_metrics WHERE run_id=$1', [runId]);
  return rows[0];
}

async function arm(runId: string, fault: string) {
  const r = await post(base,'/__lab/runs/'+runId+'/faults',{fault});
  expect(r.status).toBe(201);
}

const routingName = 'T1 routes topic patterns, fanout and direct on the actual broker';
it(routingName, async () => {
  const run = await createRun(base);
  const capture = await record(lab.pool,lab.management,run,'rq-routing',routingName);
  const t = topology(run);
  const broker = await lab.admin();
  const queue = await broker.createChannel();
  const all = 'probe.'+run.slice(0,8);
  try {
    expect((await publish(base,run,'order.created.email')).status).toBe(201);
    expect((await queue.checkQueue(t.queue('email'))).messageCount).toBe(1);
    expect((await queue.checkQueue(t.queue('sms'))).messageCount).toBe(0);
    expect((await queue.checkQueue(t.queue('webhook-out'))).messageCount).toBe(0);

    await queue.assertQueue(all,{exclusive:true,autoDelete:true});
    await queue.bindQueue(all,t.notify,'order.#');
    expect((await publish(base,run,'order.updated.sms')).status).toBe(201);
    expect((await publish(base,run,'order.payment.webhook-out')).status).toBe(201);
    expect((await queue.checkQueue(t.queue('sms'))).messageCount).toBe(1);
    expect((await queue.checkQueue(t.queue('webhook-out'))).messageCount).toBe(1);
    expect((await queue.checkQueue(all)).messageCount).toBe(2);

    expect((await publish(base,run,'order.created.any',randomUUID(),'audit')).status).toBe(201);
    expect((await publish(base,run,'order.cancelled.any',randomUUID(),'audit')).status).toBe(201);
    expect((await publish(base,run,'ops.inspect',randomUUID(),'ops')).status).toBe(201);
    expect((await publish(base,run,'ops.other',randomUUID(),'ops')).status).toBe(422);
    expect((await queue.checkQueue(t.queue('audit'))).messageCount).toBe(3);
    expect((await stats(run)).unroutable).toBe(1);
    await capture.finish();
  } finally {
    await capture.close();
    await queue.close();
    await broker.close();
  }
});

const redeliveryName = 'T2 redelivers a real process exit after DB commit but before ack';
it(redeliveryName, async () => {
  const run = await createRun(base);
  const capture=await record(lab.pool,lab.management,run,'rq-redelivery',redeliveryName);
  const id = randomUUID();
  const broker = await lab.admin();
  const queue = await broker.createChannel();
  const t = topology(run);
  const workers = [];
  try {
    // A separate consumer process with only this queue receives the job.
    // Other tests stop their consumer processes before entering this case.
    const one = lab.spawn('consumer',{ CONSUMER_QUEUE:'email', INSTANCE_ID:'consumer-a' });
    workers.push(one.child);
    const exited = once(one.child,'exit');
    await eventually(async()=> (await queue.checkQueue(t.queue('email'))).consumerCount===1);
    // The fault row is scoped to this run and does not affect other queues.
    await arm(run, 'consumer-crash-before-ack');
    expect((await publish(base,run,'order.created.email',id)).status).toBe(201);
    await eventually(async()=>one.child.exitCode!==null || one.child.signalCode!==null);
    expect((await exited)[0]).toBe(23);
    const {rows:onceSent} = await lab.pool.query('SELECT * FROM notifications_sent WHERE run_id=$1 AND message_id=$2',[run,id]);
    expect(onceSent).toHaveLength(1);
    // Broker channel cleanup may lag behind the child process exiting.
    await eventually(async()=> (await queue.checkQueue(t.queue('email'))).messageCount===1, 5000)
      .catch(async error => {
        const pending = await queue.checkQueue(t.queue('email'));
        throw Error('After crash: ready=' + pending.messageCount + ', sent=' + onceSent.length, {cause:error});
      });

    const two = lab.spawn('consumer',{ CONSUMER_QUEUE:'email', INSTANCE_ID:'consumer-b' });
    workers.push(two.child);
    await eventually(async()=> (await stats(run)).acked===1);
    const {rows:sent} = await lab.pool.query('SELECT * FROM notifications_sent WHERE run_id=$1 AND message_id=$2',[run,id]);
    expect(sent).toHaveLength(1);
    const metrics = await stats(run);
    expect(metrics.delivered).toBe(2);
    expect(metrics.duplicate_skipped).toBe(1);
    expect((await queue.checkQueue(t.queue('email'))).messageCount).toBe(0);
    await capture.finish();
    expect(capture.observed.some(e=>e.type==='delivered' && e.redelivered===true && e.messageId===id)).toBe(true);
  } finally {
    await capture.close();
    await Promise.all(workers.map(child=>stop(child)));
    await queue.close();
    await broker.close();
  }
});

const returnName = 'T6 rejects an unroutable mandatory publish even though it is confirmed by RabbitMQ';
it(returnName, async () => {
  const run = await createRun(base);
  const capture = await record(lab.pool,lab.management,run,'rq-unroutable',returnName);
  try {
    const response = await publish(base,run,'order.created.unknown',randomUUID());
    expect(response.status).toBe(422);
    const counters = await stats(run);
    expect(counters.published).toBe(1);
    expect(counters.unroutable).toBe(1);
    expect(counters.confirmed).toBe(0);
    expect(await response.json()).toMatchObject({message:'Notification was not routed'});
    await capture.finish();
    expect(capture.observed.map(e=>e.type)).toEqual(['published','returned_unroutable']);
  } finally { await capture.close(); }
});

it('T9 keeps infrastructure private and LAB_MODE faults disabled by default', async () => {
  const compose = JSON.parse(execFileSync('docker',
    ['compose','--profile','rabbitmq','config','--format','json'],{encoding:'utf8'}));
  for (const service of ['postgres','rabbit']) {
    expect(compose.services[service]).toBeDefined();
    expect(compose.services[service].ports ?? []).toEqual([]);
  }
  expect(compose.services['lab3-api'].ports[0].host_ip).toBe('127.0.0.1');
  const run = await createRun(base);
  const off = await lab.api({LAB_MODE:'false',LAB_BUG:'without-mandatory'});
  try {
    const response = await post(off.url,'/__lab/runs/'+run+'/faults',{fault:'consumer-crash-before-ack'});
    expect(response.status).toBe(404);
    expect((await publish(off.url,run,'order.created.missing')).status).toBe(422);
    expect(off.lines.join('')).toMatch(/Lab fault ignored/);
  } finally {
    await stop(off.child);
  }
});


it('T3 prefetch bounds outstanding work across a slow and a fast consumer', async () => {
  for (const prefetch of [1,0]) {
    const run = await createRun(base);
    const capture = await record(lab.pool,lab.management,run,'rq-prefetch-observation','T3');
    const children = [];
    const model = await lab.admin();
    const ch = await model.createChannel();
    const queue = topology(run).queue('email');
    try {
      await arm(run,'slow-consumer:6500');
      for (const [i,id] of ['consumer-a','consumer-b'].entries()) {
        children.push(lab.spawn('consumer',{INSTANCE_ID:id,CONSUMER_QUEUE:'email',PREFETCH:String(prefetch)}).child);
        await eventually(async()=> (await ch.checkQueue(queue)).consumerCount===i+1);
      }
      await Promise.all(Array.from({length:100},async()=>{
        expect((await publish(base,run)).status).toBe(201);
      }));
      const delivered = (id:string) => capture.observed.filter(e=>e.type==='delivered' && e.instanceId===id).length;
      await eventually(async()=>delivered('consumer-a')+delivered('consumer-b')===100);
      const slowOpen = delivered('consumer-a') -
        capture.observed.filter(e=>e.type==='acked' && e.instanceId==='consumer-a').length;
      console.log({prefetch,fastDelivered:delivered('consumer-b'),slowDelivered:delivered('consumer-a'),slowOpen});
      if (prefetch) {
        expect(delivered('consumer-b')/100).toBeGreaterThan(.90);
        expect(delivered('consumer-a')/100).toBeLessThan(.10);
      } else {
        expect(slowOpen/100).toBeGreaterThanOrEqual(.20);
        expect(delivered('consumer-a')/100).toBeGreaterThanOrEqual(.20);
        // No early acknowledgment: delivery is visibly ahead of completed work.
        expect(capture.observed.filter(e=>e.type==='acked' && e.instanceId==='consumer-a').length)
          .toBeLessThan(delivered('consumer-a'));
      }

      await eventually(async()=> (await stats(run)).acked===100,40000);
      const sent=await lab.pool.query('SELECT COUNT(DISTINCT message_id)::int AS n FROM notifications_sent WHERE run_id=$1',[run]);
      expect(sent.rows[0].n).toBe(100);
    } finally {
      await capture.close();
      await Promise.all(children.map(child=>stop(child)));
      await ch.close();await model.close();
    }
  }
});

const retryName='T4 retries after real TTL expiry then parks at the configured attempt limit';
it(retryName,async()=>{
  const run=await createRun(base);
  const capture=await record(lab.pool,lab.management,run,'rq-retry-parking',retryName);
  const worker=lab.spawn('consumer');
  try {
    const ok=randomUUID(), parked=randomUUID();
    await arm(run,'consumer-fail:'+ok+':1');
    await arm(run,'consumer-fail:'+parked+':'+maxAttempts);
    expect((await publish(base,run,'order.created.email',ok)).status).toBe(201);
    expect((await publish(base,run,'order.created.email',parked)).status).toBe(201);
    await eventually(async()=> capture.observed.some(e=>e.messageId===ok && e.type==='acked') &&
      capture.observed.some(e=>e.messageId===parked && (e.type==='acked' || e.type==='parked')));
    const counters=await stats(run);
    expect(counters.parked).toBe(1);
    expect(counters.retry_scheduled).toBe(maxAttempts);
    await capture.finish();
    for(const [id,expected] of [[ok,2],[parked,maxAttempts]] as const) {
      const attempts=capture.observed.filter(e=>e.messageId===id && e.type==='delivered');
      expect(attempts.map(e=>e.attempt)).toEqual(Array.from({length:expected},(_,i)=>i+1));
      for(let i=1;i<attempts.length;i++) {
        expect(Date.parse(attempts[i].ts)-Date.parse(attempts[i-1].ts)).toBeGreaterThanOrEqual(retryDelays[i-1]);
        expect(attempts[i].xDeath).toEqual(expect.arrayContaining([expect.objectContaining({queue:topology(run).retry(i),reason:'expired',count:1})]));
      }
    }
    const sent=await lab.pool.query('SELECT message_id FROM notifications_sent WHERE run_id=$1',[run]);
    expect(sent.rows).toEqual([{message_id:ok}]);
    const entry=capture.observed.find(e=>e.type==='parked'&&e.messageId===parked);
    console.log('T4 attempts',capture.observed.filter(e=>e.type==='delivered'&&e.messageId===parked).map(e=>[e.attempt,e.ts,e.xDeath]),'parking',entry?.xDeath);
    expect(entry?.xDeath).toEqual(expect.arrayContaining([expect.objectContaining({queue:topology(run).queue('email'),reason:'rejected',count:1})]));
  } finally {await capture.close();await stop(worker.child);}
});

it('T5 quorum delivery limit eventually dead-letters a repeatedly nacked notification',async()=>{
  const run=await createRun(base);
  const capture=await record(lab.pool,lab.management,run,'rq-quorum-observation','T5');
  const worker=lab.spawn('consumer');
  try {
    const id=randomUUID();
    await arm(run,'poison:'+id);
    expect((await publish(base,run,'order.created.email',id)).status).toBe(201);
    await eventually(async()=>capture.observed.find(e=>e.type==='parked'&&e.messageId===id));
    const delivery=capture.observed.filter(e=>e.type==='delivered'&&e.messageId===id);
    console.log('T5 delivery-count', delivery.map(e=>e.deliveryCount));
    expect(delivery.map(e=>e.deliveryCount)).toEqual(Array.from({length:deliveryLimit+1},(_,i)=>i));
    const sent=await lab.pool.query('SELECT * FROM notifications_sent WHERE run_id=$1',[run]);
    expect(sent.rows).toHaveLength(0);
    const entry=capture.observed.find(e=>e.type==='parked'&&e.messageId===id);
    expect(entry?.xDeath).toEqual(expect.arrayContaining([expect.objectContaining({reason:'delivery_limit'})]));
  } finally {await capture.close();await stop(worker.child);}
});

const orderingName='T7 ordered baseline and out-of-order completion when a held delivery is requeued';
it(orderingName,async()=>{
  const run=await createRun(base);
  const capture=await record(lab.pool,lab.management,run,'rq-ordering',orderingName);
  const model=await lab.admin();
  const ch=await model.createChannel();
  const q=topology(run).queue('email');
  const baseline=lab.spawn('consumer',{PREFETCH:'1',CONSUMER_QUEUE:'email'});
  try {
    const ids=[randomUUID(),randomUUID(),randomUUID()];
    for(const id of ids) expect((await publish(base,run,'order.created.email',id)).status).toBe(201);
    await eventually(async()=> (await stats(run)).acked===3);
    const {rows}=await lab.pool.query('SELECT message_id FROM notifications_sent WHERE run_id=$1 ORDER BY id',[run]);
    expect(rows.map(row=>row.message_id)).toEqual(ids);
    await stop(baseline.child);
    await eventually(async()=> (await ch.checkQueue(q)).consumerCount===0);

    const next=[randomUUID(),randomUUID(),randomUUID()];
    for(const id of next) expect((await publish(base,run,'order.created.email',id)).status).toBe(201);
    await ch.prefetch(3);
    const received:import('amqplib').ConsumeMessage[]=[];
    await ch.consume(q,m=>{if(m)received.push(m);});
    await eventually(async()=>received.length===3);
    expect(received.map(m=>m.properties.messageId)).toEqual(next);
    const completed:string[]=[];
    async function ack(index:number) {
      const m=received[index];
      const messageId=m.properties.messageId!;
      ch.ack(m);
      completed.push(messageId);
      await notify(lab.pool,run,'acked',{messageId,queue:q,instanceId:'test-reader',redelivered:m.fields.redelivered});
    }
    await ack(0);
    ch.nack(received[1],false,true);
    await notify(lab.pool,run,'nacked',{messageId:next[1],queue:q,requeue:true,instanceId:'test-reader'});
    await ack(2);
    await eventually(async()=>received.length===4);
    expect(received[3].fields.redelivered).toBe(true);
    expect(received[3].properties.messageId).toBe(next[1]);
    await ack(3);
    expect(completed).toEqual([next[0],next[2],next[1]]);
    console.log('T7 baseline',rows.map(row=>ids.indexOf(row.message_id)+1),'acks after requeue', completed.map(id=>next.findIndex(x=>x===id)+1));
    await capture.finish();
  } finally {
    await stop(baseline.child);await capture.close();await ch.close();await model.close();
  }
});

it('T8 replaces a broker-closed channel in the same process and replays unfinished delivery',async()=>{
  const run=await createRun(base);
  const capture=await record(lab.pool,lab.management,run,'rq-recovery-observation','T8');
  const worker=lab.spawn('consumer',{CONSUMER_QUEUE:'email'});
  try {
    await arm(run,'close-channel-before-ack');
    const id=randomUUID();
    expect((await publish(base,run,'order.created.email',id)).status).toBe(201);
    await eventually(async()=> (await stats(run)).duplicate_skipped===1 &&
      capture.observed.some(e=>e.type==='acked'&&e.messageId===id));
    expect(worker.child.exitCode).toBeNull();
    expect(capture.observed.some(e=>e.type==='consumer_cancelled')).toBe(true);
    expect(capture.observed.some(e=>e.type==='delivered'&&e.redelivered===true&&e.messageId===id)).toBe(true);
    const {rows}=await lab.pool.query('SELECT * FROM notifications_sent WHERE run_id=$1 AND message_id=$2',[run,id]);
    expect(rows).toHaveLength(1);
  } finally {await capture.close();await stop(worker.child);}
});
