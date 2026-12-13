import { createHmac } from 'node:crypto';
import { decrypt } from './shared/crypto';
import { exchangeGrant, offlineType, type TokenPair } from './shared/shopify';
import { startHarness, type ApiServer } from './test-support/harness';

describe('P20-1 infrastructure and safe evidence', () => {
  let lab: Awaited<ReturnType<typeof startHarness>>;
  let api: ApiServer;
  let disabled: ApiServer;
  beforeAll(async () => {
    lab = await startHarness({ RECOVERY_WINDOW_MS:'1200', ACCESS_TTL_S:'2' });
    api = await lab.startApi();
    disabled = await lab.startApi({ LAB_MODE:'false', LAB_BUG:'verify-wrong-header' });
  });
  afterAll(async () => { await lab?.stop(); });
  const json = { 'content-type':'application/json' };
  const post = (url: string, body: object, headers: Record<string,string> = {}) =>
    fetch(url,{method:'POST',headers:{...json,...headers},body:JSON.stringify(body)});

  it('T12: keeps fake tokens, encryption keys and request signatures out of logs, SSE and fixtures', async () => {
    const {runId,shops:[shop]} = await lab.createRun(api,1);
    const key = Buffer.from(lab.env.TOKEN_ENC_KEY,'base64');
    const {rows:[{legacy_token_enc:before}]} = await lab.pool.query('SELECT legacy_token_enc FROM shop_tokens WHERE run_id=$1',[runId]);
    const legacy = decrypt(before,key);
    expect(before.includes(Buffer.from(legacy))).toBe(false);
    const sse = await fetch(api.url+'/runs/'+runId+'/events',{signal:AbortSignal.timeout(5000)});
    expect(sse.headers.get('content-type')).toMatch(/text\/event-stream/i);
    const reader = sse.body!.getReader();
    try {
      const path='/internal/runs/'+runId+'/shops/'+shop+'/token';
      const timestamp=String(Math.floor(Date.now()/1000));
      const sig=createHmac('sha256',lab.env.PROVIDER_HMAC_SECRET).update(timestamp+'.POST.'+path+'.{}').digest('hex');
      const response=await post(api.providerUrl+path,{}, {'x-atlas-timestamp':timestamp,'x-atlas-signature':sig});
      expect(response.status).toBe(200);
      expect((await response.json() as {accessToken:string}).accessToken===legacy).toBe(true);
      let data='';
      while (!data.includes('"provider_ok"')) {
        const result = await reader.read();
        if (result.done) throw new Error('SSE closed before provider_ok');
        data += Buffer.from(result.value).toString('utf8');
      }
      expect(data.includes(legacy)||data.includes(sig)).toBe(false);
      const evidence=await lab.assertEvidence([sig]);
      expect(evidence.tokenCount).toBeGreaterThan(0);
      expect(evidence.eventCount).toBeGreaterThan(0);
      expect(evidence.logCount).toBeGreaterThan(0);
    } finally { await reader.cancel(); }
  });

  it('rejects fail-injection on disabled API, keeps the provider off the public port, and ignores disabled LAB_BUG', async () => {
    const {runId,shops:[shop]} = await lab.createRun(disabled,1);
    const path='/internal/runs/'+runId+'/shops/'+shop+'/token';
    expect((await post(disabled.url+path,{})).status).toBe(404);
    expect((await post(disabled.providerUrl+path,{}, {'x-lab-fail-mode':'refresh-invalid'})).status).toBe(400);
    expect((await post(disabled.url+'/runs',{}, {'x-lab-fail-mode':'refresh-invalid'})).status).toBe(400);
    expect((await fetch(disabled.url+'/__lab/runs/'+runId+'/stats')).status).toBe(404);
    const url=disabled.url+'/runs/'+runId;
    expect((await fetch(url+'/flags/expiring_tokens',{method:'PUT',headers:json,body:JSON.stringify({percent:100,reason:'disabled-mode check'})})).status).toBe(200);
    const result=await post(url+'/migrations/expiring-tokens/run',{batchSize:1});
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({migrated:1});
  });

  it('models migration replay, rotation and expired access without a remote Shopify call', async () => {
    const {runId,shops:[shop]} = await lab.createRun(api,1);
    const {rows:[{legacy_token_enc}]} = await lab.pool.query('SELECT legacy_token_enc FROM shop_tokens WHERE run_id=$1',[runId]);
    const token=decrypt(legacy_token_enc,Buffer.from(lab.env.TOKEN_ENC_KEY,'base64'));
    const scope={'x-lab-run-id':runId,'x-lab-shop':shop};
    const fake=lab.fakeUrl;
    const credentials={client_id:lab.env.SHOPIFY_CLIENT_ID,client_secret:lab.env.SHOPIFY_CLIENT_SECRET};
    const admin = (value:string) => post(fake+'/admin/api/graphql.json',{query:'{ shop { name } }'},
      {...scope,'x-shopify-access-token':value});
    const exchange = () => post(fake+'/admin/oauth/access_token',{...credentials,grant_type:exchangeGrant,
      subject_token:token,subject_token_type:offlineType,requested_token_type:offlineType,expiring:1},scope);
    const refresh = (value:string) => post(fake+'/admin/oauth/access_token',{...credentials,grant_type:'refresh_token',refresh_token:value},scope);
    expect((await admin(token)).status).toBe(200);
    const a=await (await exchange()).json() as TokenPair;
    expect(typeof a.refresh_token).toBe('string');
    expect((await admin(token)).status).toBe(401);
    const replay=await (await exchange()).json() as TokenPair;
    expect(replay.access_token===a.access_token && replay.refresh_token===a.refresh_token).toBe(true);
    expect((await admin(a.access_token)).status).toBe(200);
    const b=await (await refresh(a.refresh_token)).json() as TokenPair;
    expect(typeof b.refresh_token==='string' && b.refresh_token!==a.refresh_token).toBe(true);
    expect((await refresh(a.refresh_token)).status).toBe(200);
    expect((await refresh(b.refresh_token)).status).toBe(200);
    const terminal=await refresh(a.refresh_token);
    expect(terminal.status).toBe(401);
    expect(await terminal.json()).toEqual({error:'invalid_request'});
    await new Promise(resolve=>setTimeout(resolve,2100));
    const expired=await exchange();
    expect(expired.status).toBe(400);
    expect(await expired.json()).toEqual({error:'invalid_subject_token'});
    expect((await admin(a.access_token)).status).toBe(401);
  });
});
