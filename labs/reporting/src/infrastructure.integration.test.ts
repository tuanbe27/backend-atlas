import { randomUUID } from 'node:crypto';
import { assertSafe } from './shared/trace';
import { shop, startHarness, until } from './test-support/harness';

it('T10: lab mode off, limits, log scrubbing, SSE and TTL cleanup',async()=>{
  const h=await startHarness({LAB_MODE:'false',LAB_FAULT:'consumer-crash-after-db',MAX_RUNS:'1',MAX_EVENTS_PER_RUN:'1'});
  try {
    const r=await h.run();
    expect(await h.request('/health')).toEqual({status:'ok'});
    const worker=r.consumer();
    await h.request('/__lab'+r.root+'/faults','POST',{fault:'skip-messages:1'},404);
    await h.request('/runs','POST',{fault:'topic-retention-ms:100'},400);
    await h.request('/runs','POST',{},429);
    const order={orderId:randomUUID(),eventId:randomUUID(),shop,occurredAt:new Date().toISOString(),
      version:1,type:'order.created',data:{status:'open',totalCents:0}};
    await h.request(r.root+'/events','POST',{events:[{...order,version:0}]},400);
    await h.request(r.root+'/report?from=not-a-date','GET',undefined,400);
    const ctrl=new AbortController();
    const trace=await fetch(h.base+r.root+'/trace',{signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(30000)])});
    try {
      await h.request(r.root+'/events','POST',{events:[order]});
      await h.request(r.root+'/events','POST',{events:[order]},409);
      await until(()=>r.trace().some(e=>e.type==='offset_committed'),'offset');
      const reader=trace.body!.getReader();
      let text='';
      while (!text.includes('event_ingested')) {
        const chunk=await reader.read();
        if (chunk.done) break;
        text+=Buffer.from(chunk.value).toString();
      }
      expect(text).toContain('event_ingested');
    } finally { ctrl.abort(); }
    expect(worker.exitCode).toBeNull();
    expect(await h.request('/metrics')).toMatchObject({aggregate_updated:1,offset_committed:1});
    expect(h.logs.join('')).toContain('Ignoring fault env: LAB_MODE disabled');
    await h.db.query("UPDATE runs SET expires_at=now()-interval '1 second' WHERE run_id=$1",[r.id]);
    await until(async()=>!(await h.db.query('SELECT 1 FROM runs')).rowCount
      && !(await h.admin.listTopics()).includes(r.topics.orders)
      && !(await h.admin.listGroups()).groups.some(g=>g.groupId===r.topics.group),'expiry',30000,500);
    await h.request(r.root+'/state','GET',undefined,404);
    const output=JSON.stringify([h.logs,h.events]);
    assertSafe(output);
    expect(output).not.toContain(h.db.options.connectionString);
  } finally { await h.shutdown(); }
});
