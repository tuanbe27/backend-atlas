#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose exec -T -e WITH_LAB5="${WITH_LAB5:-false}" lab6-api node <<'NODE'
const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {reader,poll,disconnect}=require('./dist/shared/kafka');
async function req(path,body,host='127.0.0.1:3006') {
  const r=await fetch('http://'+host+path,{method:body?'POST':'GET',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  if(!r.ok) throw Error(path+' HTTP '+r.status);
  return r.json();
}
async function source() {
  const shop='demo.myshopify.com';
  if(process.env.WITH_LAB5!=='true') return {orderId:randomUUID(),eventId:randomUUID(),shop,
    type:'order.created',version:1,occurredAt:new Date().toISOString(),data:{status:'open',totalCents:3200}};
  const host='source-api:3005';
  const {runId}=await req('/runs',{},host);
  const {orderId}=await req('/runs/'+runId+'/orders',{shop,totalCents:3200},host);
  const c=await reader('smoke.'+runId.slice(0,8));
  try {
    c.assign([0,1,2].map(partition=>({topic:'ko.'+runId.slice(0,8)+'.orders',partition,offset:0})));
    const deadline=Date.now()+40000;
    while(Date.now()<deadline) {
      const m=await poll(c);
      if(m?.key?.toString()===orderId) return JSON.parse(m.value.toString());
    }
    throw Error('No matching Lab 5 record');
  } finally {await disconnect(c)}
}
(async()=>{
  const {runId}=await req('/runs',{}),base='/runs/'+runId;
  const order=await source();
  const next={...order,orderId:randomUUID(),eventId:randomUUID(),
    occurredAt:new Date(Date.parse(order.occurredAt)+7200000).toISOString()};
  await req(base+'/events',{events:[order,order]});
  const deadline=Date.now()+60000;
  let sent=false;
  while(Date.now()<deadline){
    const state=await req(base+'/state');
    if(state.metrics.duplicate_skipped===1 && !sent) { await req(base+'/events',{events:[next]}); sent=true; }
    if(state.metrics.batch_exported && !state.lag && state.raw_count===2) {
      const {buckets}=await req(base+'/report?shop='+order.shop);
      if(buckets.length!==2 || buckets[0].gross_cents!=='3200' || !buckets[0].finalized ||
        !buckets[0].complete || state['warehouse.shop_hourly_v'].length!==1) throw Error('Unexpected report');
      console.log('compose-smoke PASS',JSON.stringify({sourceLab5:process.env.WITH_LAB5,runId,buckets,lag:state.lag}));
      return;
    }
    await delay(300);
  }
  throw Error('Report did not converge');
})().catch(e=>{console.error(e);process.exitCode=1});
NODE
