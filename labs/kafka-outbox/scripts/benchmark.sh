#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
compose() { docker compose --profile kafka "$@"; }
id=$(curl -fsS -X POST 'http://127.0.0.1:3005/runs' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).runId")
[[ "$id" =~ ^[0-9a-f-]{36}$ ]]
kafka=$(compose ps -q kafka)
docker stats --no-stream --format 'Kafka before: {{.MemUsage}}' "$kafka"
RUN_ID="$id" node <<'NODE'
const autocannon = require('autocannon');
const {setTimeout:delay}=require('node:timers/promises');
const run='http://127.0.0.1:3005/runs/'+process.env.RUN_ID;
(async()=>{
  const result=await autocannon({
    url:run+'/orders',method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({shop:'benchmark.myshopify.com',totalCents:1250}),
    amount:100,connections:4,pipelining:1,
  });
  const {requests,errors,non2xx,duration}=result;
  if(errors||non2xx||requests.total!==100) throw Error('Invalid benchmark responses');
  console.log(JSON.stringify({duration,orders:requests.total,requestsPerSecond:requests.total/duration,errors,non2xx}));
  const deadline=Date.now()+60000;
  while(Date.now()<deadline){
    const s=await (await fetch(run+'/state')).json();
    if(s.lag===0 && !s.outbox.length && s.projection.length===100) return;
    await delay(250);
  }
  throw Error('Incomplete projection');
})().catch(e=>{console.error(e);process.exitCode=1});
NODE
docker stats --no-stream --format 'Kafka after: {{.MemUsage}}' "$kafka"
compose exec -T postgres psql -U lab -d outbox -v ON_ERROR_STOP=1 -c "
  SELECT count(*) AS projected,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (p.applied_at-o.updated_at))*1000) AS p50_ms,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM (p.applied_at-o.updated_at))*1000) AS p95_ms
  FROM orders o JOIN order_projection p USING(run_id,order_id) WHERE run_id='$id';"
