#!/usr/bin/env bash
set -euo pipefail
node <<'NODE'
const {setTimeout:delay}=require('node:timers/promises');
async function req(path,body,method=body?'POST':'GET'){
  const res=await fetch('http://127.0.0.1:3005'+path,{method,headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  if (!res.ok) throw Error(path+' HTTP '+res.status);
  return res.json();
}
(async()=>{
  const {runId}=await req('/runs',{}), path='/runs/'+runId;
  const {orderId}=await req(path+'/orders',{shop:'demo.myshopify.com',totalCents:3200});
  const end=Date.now()+60000;
  while(Date.now()<end){
    const s=await req(path+'/state');
    if(s.projection.length===1 && s.projection[0].order_id===orderId &&
       s.projection[0].total_cents===3200 && s.shop_totals[0].order_count===1 &&
       s.outbox.length===0 && s.lag===0 && s.kafka.group.members.length===2 &&
       s.kafka.group.members.every(m=>m.partitions.length>0)){
      console.log('compose-smoke PASS',JSON.stringify({orderId,projection:1,lag:s.lag,group:s.kafka.group}));
      return;
    }
    await delay(300);
  }
  throw Error('Projection or group lag did not converge');
})().catch(e=>{console.error(e);process.exitCode=1});
NODE
