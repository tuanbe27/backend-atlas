import { createHmac } from 'node:crypto';
import { decrypt } from './shared/crypto';
import { capture, startHarness } from './test-support/harness';

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Api = Awaited<ReturnType<Harness['startApi']>>;

describe('Internal HMAC provider', () => {
  let lab: Harness, api: Api;
  beforeAll(async () => {
    lab = await startHarness();
    api = await lab.startApi({ HMAC_MAX_SKEW_S: '300' });
  });
  afterAll(async () => { await lab?.stop(); });

  function sign(path: string, body: string, seconds = Math.floor(Date.now() / 1000)) {
    const signature = createHmac('sha256', lab.env.PROVIDER_HMAC_SECRET!)
      .update(`${seconds}.POST.${path}.${body}`).digest('hex');
    return { 'X-Atlas-Timestamp': String(seconds), 'X-Atlas-Signature': signature };
  }

  function post(path: string, headers: Record<string, string>, body = '{}') {
    return fetch(api.providerUrl + path, {
      method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers },
    });
  }

  const title = 'T3 authenticates the raw body, shop path and timestamp without disclosing the rejection reason';
  it(title, async () => {
    const { runId, shops: [shop, other] } = await lab.createRun(api, 2);
    const path = `/internal/runs/${runId}/shops/${shop}/token`;
    const finish = await capture(lab.pool, runId, 'sr-provider-hmac', 'src/provider.integration.test.ts', title);
    try {
      const valid = sign(path, '{}');
      const accepted = await post(path, valid);
      expect(accepted.status).toBe(200);
      expect(accepted.headers.get('cache-control')).toBe('no-store');
      const payload = await accepted.json() as { shop: string; kind: string; accessToken: string; expiresAt: null };
      const { rows: [stored] } = await lab.pool.query(
        'SELECT kind, status, legacy_token_enc FROM shop_tokens WHERE run_id=$1 AND shop=$2', [runId, shop],
      );
      expect([stored.kind, stored.status, payload.shop, payload.kind, payload.expiresAt])
        .toEqual(['legacy', 'active', shop, 'legacy', null]);
      const key = Buffer.from(lab.env.TOKEN_ENC_KEY!, 'base64');
      expect(payload.accessToken === decrypt(stored.legacy_token_enc, key)).toBe(true);

      const signature = valid['X-Atlas-Signature'];
      const altered = (signature[0] === '0' ? '1' : '0') + signature.slice(1);
      const rejected = [
        await post(path, { ...valid, 'X-Atlas-Signature': altered }),
        await post(path, sign(path, '{}', Math.floor(Date.now() / 1000) - 301)),
        await post(path.replace(shop, other), valid),
        await post(path, {}),
      ];
      for (const response of rejected) {
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'unauthorized' });
      }
      const metrics = await fetch(api.url + `/runs/${runId}/metrics`);
      expect(metrics.status).toBe(200);
      expect(await metrics.json()).toMatchObject({ provider_ok: 1, provider_rejected: 4, refresh_calls: 0 });
      const { byShop } = await lab.stats(runId);
      for (const name of [shop, other]) {
        expect(byShop[name]).toMatchObject({ refreshCalls: 0, exchangeCalls: 0 });
      }
    } finally {
      await finish();
    }
  });

  it('accepts an empty body, signs exact JSON bytes and rejects malformed inputs', async () => {
    const { runId, shops: [shop] } = await lab.createRun(api, 1);
    const path = `/internal/runs/${runId}/shops/${shop}/token`;
    const signed = sign(path, '{}');
    expect((await post(path, sign(path, ''), '')).status).toBe(200);
    expect((await post(path, signed, '{ }')).status).toBe(401);
    expect((await post(path, sign(path, '{ }'), '{ }')).status).toBe(200);
    expect((await post(path, { ...signed, 'X-Atlas-Signature': '00' })).status).toBe(401);
    expect((await post(path, { ...signed, 'X-Atlas-Signature': 'z'.repeat(64) })).status).toBe(401);
    expect((await post(path, { ...signed, 'X-Lab-Fail-Mode': 'unknown' })).status).toBe(400);
    const nonempty = '{"shop":"unexpected"}';
    expect((await post(path, sign(path, nonempty), nonempty)).status).toBe(400);
    const invalid = path.replace(shop, 'not-a-shop');
    expect((await post(invalid, sign(invalid, '{}'))).status).toBe(400);
    expect((await fetch(api.url + path, { method: 'POST', headers: signed })).status).toBe(404);
    const metrics = await fetch(api.url + `/runs/${runId}/metrics`);
    expect(await metrics.json()).toMatchObject({ provider_ok: 2, provider_rejected: 3 });
    expect((await lab.stats(runId)).byShop[shop].refreshCalls).toBe(0);
    const { rows } = await lab.pool.query('SELECT kind,status FROM shop_tokens WHERE run_id=$1', [runId]);
    expect(rows).toEqual([{ kind: 'legacy', status: 'active' }]);
  });
});
