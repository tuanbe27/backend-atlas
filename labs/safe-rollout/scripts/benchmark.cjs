const assert = require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {startHarness}=require('../dist/test-support/harness');
const autocannon=require(process.env.AUTOCANNON_MODULE || 'autocannon');

(async()=>{
  const lab=await startHarness();
  try {
    const a=await lab.startApi(), b=await lab.startApi();
    const {runId,shops:[shop]}=await lab.createRun(a,1);
    const root=a.url+'/runs/'+runId;
    const headers={'content-type':'application/json'};
    const flag=await fetch(root+'/flags/expiring_tokens',{method:'PUT',headers,body:JSON.stringify({percent:100,reason:'benchmark synthetic'})});
    assert.equal(flag.status,200);
    const batch=await fetch(root+'/migrations/expiring-tokens/run',{method:'POST',headers,body:'{"batchSize":1}'});
    assert.equal((await batch.json()).migrated,1);
    await lab.pool.query("UPDATE shop_tokens SET access_expires_at=now()-interval '1 second' WHERE run_id=$1 AND shop=$2",[runId,shop]);
    const path='/internal/runs/'+runId+'/shops/'+shop+'/token';
    const ts=String(Math.floor(Date.now()/1000));
    const signature=createHmac('sha256',lab.env.PROVIDER_HMAC_SECRET).update(ts+'.POST.'+path+'.{}').digest('hex');
    const auth={...headers,'x-atlas-timestamp':ts,'x-atlas-signature':signature};
    const samples=[];
    const benchmark=url=>new Promise((resolve,reject)=>{
      const run=autocannon({url:url+path,connections:15,amount:15,pipelining:1,method:'POST',headers:auth,body:'{}'},(error,result)=>error?reject(error):resolve(result));
      run.on('response',(_client,status,_bytes,ms)=>{if(status===200)samples.push(ms);});
    });
    const results=await Promise.all([benchmark(a.providerUrl),benchmark(b.providerUrl)]);
    samples.sort((a,b)=>a-b);
    const percentile=p=>samples[Math.ceil(p*samples.length)-1];
    const {byShop}=await lab.stats(runId);
    console.log('P20_BENCH '+JSON.stringify({
      p50Ms:percentile(0.5),p95Ms:percentile(0.95),
      requests:results.reduce((n,x)=>n+x.requests.total,0),status200:samples.length,
      refreshCalls:byShop[shop].refreshCalls,
    }));
  } finally {await lab.stop();}
})().catch(()=>{console.error('Safe rollout benchmark did not complete');process.exitCode=1;});
