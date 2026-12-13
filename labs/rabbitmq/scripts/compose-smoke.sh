#!/usr/bin/env bash
set -euo pipefail
base="${RABBIT_LAB_URL:-http://127.0.0.1:3003}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
compose=(docker compose -f "$root/compose.yaml" --profile rabbitmq)
if "${compose[@]}" port rabbit 5672 2>/dev/null | grep -q '[0-9]'; then
  echo 'AMQP port unexpectedly published' >&2; exit 1
fi
if "${compose[@]}" port rabbit 15672 2>/dev/null | grep -q '[0-9]'; then
  echo 'Management port unexpectedly published' >&2; exit 1
fi
if "${compose[@]}" port postgres 5432 2>/dev/null | grep -q '[0-9]'; then
  echo 'Postgres port unexpectedly published' >&2; exit 1
fi
BASE="$base" node <<'NODE'
const assert=require('node:assert/strict');
const { setTimeout: wait }=require('node:timers/promises');
async function call(path, data) {
  return fetch(process.env.BASE+path, data===undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
  });
}
(async()=>{
  assert.equal((await call('/health')).status,200);
  const run=await call('/runs',{});
  assert.equal(run.status,201);
  const {runId}=await run.json();
  const path='/runs/'+runId;
  assert.equal((await call('/__lab'+path+'/faults',{fault:'consumer-crash-before-ack'})).status,404);
  assert.equal((await call(path+'/notify',{routingKey:'order.created.email',payload:{sample:true}})).status,201);
  assert.equal((await call(path+'/notify',{routingKey:'order.created.unbound',payload:{sample:true}})).status,422);
  for(let i=0;i<60;i++){
    const res=await call(path+'/state');
    if(res.ok){
      const state=await res.json();
      if(state.notifications_sent.length===1 && state.metrics.acked===1 && state.metrics.unroutable===1 &&
        state.rabbit.every(q=>q.unacknowledged===0&&q.ready===0)){
        console.log('PASS: notifications=1 acked=1 unroutable=1 ready=0 unacknowledged=0, lab route=404');
        return;
      }
    }
    await wait(500);
  }
  throw Error('Timed out waiting for projection and drained queues');
})().catch(error=>{console.error(error.message);process.exitCode=1;});
NODE
