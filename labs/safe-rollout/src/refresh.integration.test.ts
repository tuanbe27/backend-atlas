import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { decrypt } from './shared/crypto';
import { saveRefreshedPair } from './shared/token-store';
import { capture, startHarness } from './test-support/harness';

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Api = Awaited<ReturnType<Harness['startApi']>>;

describe('Expiring provider across API instances', () => {
  let lab: Harness, first: Api, second: Api;
  let key: Buffer;
  beforeAll(async () => {
    lab = await startHarness({ FAKE_MAX_LIVE_PAIRS: '2' });
    key = Buffer.from(lab.env.TOKEN_ENC_KEY!, 'base64');
    first = await lab.startApi({ REFRESH_SKEW_MS: '100' });
    second = await lab.startApi({ REFRESH_SKEW_MS: '100' });
  });
  afterAll(async () => { await lab?.stop(); });

  async function migrated(shopCount: number, expired: boolean) {
    const run = await lab.createRun(first, shopCount);
    const base = first.url + '/runs/' + run.runId;
    const headers = { 'Content-Type': 'application/json' };
    const flag = await fetch(base + '/flags/expiring_tokens', {
      method: 'PUT', headers, body: JSON.stringify({ percent: 100, reason: 'prepare expiring provider' }),
    });
    expect(flag.status).toBe(200);
    const migration = await fetch(base + '/migrations/expiring-tokens/run', {
      method: 'POST', headers, body: JSON.stringify({ batchSize: shopCount }),
    });
    expect(migration.status).toBe(200);
    const result = await lab.pool.query(
      "SELECT shop FROM shop_tokens WHERE run_id=$1 AND kind='expiring' AND status='active'", [run.runId],
    );
    expect(result.rowCount).toBe(shopCount);
    if (expired) {
      // Make the provider observe expiry deterministically, without reducing the refreshed pair's lifetime.
      await lab.pool.query(
        "UPDATE shop_tokens SET access_expires_at=clock_timestamp()-interval '1 second' WHERE run_id=$1", [run.runId],
      );
    }
    return run;
  }

  async function request(api: Api, runId: string, shop: string, mode?: string) {
    const path = `/internal/runs/${runId}/shops/${shop}/token`;
    const seconds = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', lab.env.PROVIDER_HMAC_SECRET!)
      .update(`${seconds}.POST.${path}.{}`).digest('hex');
    const response = await fetch(api.providerUrl + path, {
      method: 'POST', body: '{}',
      headers: {
        'Content-Type': 'application/json', 'X-Atlas-Timestamp': seconds, 'X-Atlas-Signature': signature,
        ...(mode ? { 'X-Lab-Fail-Mode': mode } : {}),
      },
    });
    const body = await response.json() as { accessToken?: string; error?: string; kind?: string; expiresAt?: string };
    return { status: response.status, body, retryAfter: response.headers.get('retry-after') };
  }

  async function metrics(runId: string) {
    const response = await fetch(second.url + `/runs/${runId}/metrics`);
    expect(response.status).toBe(200);
    return response.json();
  }

  async function stored(runId: string, shop: string) {
    const { rows: [row] } = await lab.pool.query(
      `SELECT status, token_version, access_token_enc, refresh_token_enc, access_expires_at, refresh_expires_at
       FROM shop_tokens WHERE run_id=$1 AND shop=$2`, [runId, shop],
    );
    return {
      version: Number(row.token_version), status: String(row.status),
      accessToken: decrypt(row.access_token_enc, key), refreshToken: decrypt(row.refresh_token_enc, key),
      expiresAt: row.access_expires_at as Date, refreshExpiresAt: row.refresh_expires_at as Date,
    };
  }

  it('T4 returns the unexpired stored access token without refreshing', async () => {
    const { runId, shops: [shop] } = await migrated(1, false);
    const before = await stored(runId, shop);
    const { status, body } = await request(first, runId, shop);
    expect(status).toBe(200);
    expect(body.kind).toBe('expiring');
    expect(body.accessToken === before.accessToken).toBe(true);
    expect(body.expiresAt).toBe(before.expiresAt.toISOString());
    expect((await stored(runId, shop)).version).toBe(before.version);
    expect(await metrics(runId)).toMatchObject({ refresh_calls: 0, provider_ok: 1 });
    expect((await lab.stats(runId)).byShop[shop].refreshCalls).toBe(0);
  });

  const flight = 'T5 refreshes exactly once for 30 concurrent requests across two APIs';
  it(flight, async () => {
    const { runId, shops: [shop] } = await migrated(1, true);
    const before = await stored(runId, shop);
    const finish = await capture(lab.pool, runId, 'sr-refresh-single-flight', 'src/refresh.integration.test.ts', flight);
    try {
      // Hold the row until at least two API connections contend; don't assume a network latency.
      const gate = await lab.pool.connect();
      let requests: Promise<Awaited<ReturnType<typeof request>>[]>;
      let waiters = 0;
      try {
        await gate.query('BEGIN');
        await gate.query('SELECT shop FROM shop_tokens WHERE run_id=$1 AND shop=$2 FOR UPDATE', [runId, shop]);
        requests = Promise.all(Array.from({ length: 30 }, (_, i) => request(i % 2 ? first : second, runId, shop)));
        const deadline = Date.now() + 3000;
        do {
          const { rows: [row] } = await gate.query(
            `SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type='Lock' AND query ILIKE '%shop_tokens%'`,
          );
          waiters = row.n;
          if (waiters >= 2) break;
          await gate.query('SELECT pg_stat_clear_snapshot()');
          await sleep(10);
        } while (Date.now() < deadline);
      } finally {
        await gate.query('ROLLBACK');
        gate.release();
      }
      const responses = await requests;
      expect(waiters).toBeGreaterThanOrEqual(2);
      expect((await lab.stats(runId)).byShop[shop].refreshCalls).toBe(1);
      expect(responses.map(r => r.status)).toEqual(Array(30).fill(200));
      const after = await stored(runId, shop);
      expect(after.version).toBe(before.version + 1);
      expect(after.accessToken !== before.accessToken && after.refreshToken !== before.refreshToken).toBe(true);
      expect(responses.every(r => r.body.accessToken === after.accessToken)).toBe(true);
      const counts = await metrics(runId) as Record<string, number>;
      expect(counts).toMatchObject({ provider_ok: 30, refresh_calls: 1 });
      expect(counts.refresh_waited).toBeGreaterThanOrEqual(1);
    } finally {
      await finish();
    }
  });

  const errors = 'T6 retries a transient refresh with the same token but requires reauthorization after invalid_request';
  it(errors, async () => {
    const { runId, shops: [transient, invalid] } = await migrated(2, true);
    const finish = await capture(lab.pool, runId, 'sr-refresh-errors', 'src/refresh.integration.test.ts', errors);
    try {
      const activeBefore = await stored(runId, transient);
      const retry = await request(first, runId, transient, 'refresh-5xx-once');
      expect(retry.status).toBe(200);
      const activeAfter = await stored(runId, transient);
      expect(activeAfter.version).toBe(activeBefore.version + 1);
      expect(retry.body.accessToken === activeAfter.accessToken).toBe(true);
      expect((await lab.stats(runId)).byShop[transient]).toMatchObject({ refreshCalls: 2, distinctRefreshTokens: 1 });

      const stale = await stored(runId, invalid);
      const rejected = await request(first, runId, invalid, 'refresh-invalid');
      expect(rejected.status).toBe(409);
      expect(rejected.body).toEqual({ error: 'needs_reauth' });
      const blocked = await stored(runId, invalid);
      expect(blocked.status).toBe('needs_reauth');
      expect(blocked.version).toBe(stale.version);
      expect((await lab.stats(runId)).byShop[invalid].refreshCalls).toBe(1);
      const again = await request(second, runId, invalid);
      expect(again.status).toBe(409);
      expect(again.body).toEqual({ error: 'needs_reauth' });
      expect((await lab.stats(runId)).byShop[invalid].refreshCalls).toBe(1);
      expect(await metrics(runId)).toMatchObject({
        refresh_calls: 3, provider_ok: 1, reauth_required: 1, refresh_failed_retryable: 0,
      });
    } finally {
      await finish();
    }
  });

  it('T6b exhausts both backoffs, advises a retry and keeps the stored pair on persistent 503', async () => {
    const { runId, shops: [shop] } = await migrated(1, true);
    // The exchange and first refresh fill this fake shop's two live-pair slots.
    expect((await request(first, runId, shop)).status).toBe(200);
    await lab.pool.query(
      "UPDATE shop_tokens SET access_expires_at=clock_timestamp()-interval '1 second' WHERE run_id=$1", [runId],
    );
    const before = await stored(runId, shop);
    const started = performance.now();
    const failure = await request(second, runId, shop);
    expect(failure.status).toBe(503);
    expect(failure.retryAfter).toBe('1');
    expect(failure.body).toEqual({ error: 'temporarily_unavailable' });
    expect(performance.now() - started).toBeGreaterThanOrEqual(390);
    const after = await stored(runId, shop);
    expect(after.version).toBe(before.version);
    expect(after.status).toBe('active');
    expect(after.accessToken === before.accessToken && after.refreshToken === before.refreshToken).toBe(true);
    expect(after.expiresAt).toEqual(before.expiresAt);
    expect(after.refreshExpiresAt).toEqual(before.refreshExpiresAt);
    expect(await metrics(runId)).toMatchObject({
      refresh_calls: 4, refresh_failed_retryable: 1, provider_ok: 1, reauth_required: 0,
    });
    expect((await lab.stats(runId)).byShop[shop]).toMatchObject({ refreshCalls: 4, distinctRefreshTokens: 2 });
  });

  it('T7 refuses a late write after another refresh advanced token_version', async () => {
    const { runId, shops: [shop] } = await migrated(1, true);
    const stale = await stored(runId, shop);
    const refreshed = await request(first, runId, shop);
    expect(refreshed.status).toBe(200);
    const current = await stored(runId, shop);
    expect(current.version).toBe(stale.version + 1);
    expect(refreshed.body.accessToken === current.accessToken).toBe(true);

    const client = await lab.pool.connect();
    try {
      expect(await saveRefreshedPair(client, runId, shop, stale.version, stale, key)).toBe(0);
    } finally {
      client.release();
    }
    const after = await stored(runId, shop);
    expect(after.version).toBe(current.version);
    expect(after.accessToken === current.accessToken && after.refreshToken === current.refreshToken).toBe(true);
    expect(await metrics(runId)).toMatchObject({ refresh_calls: 1, stale_write_skipped: 1 });
    expect((await lab.stats(runId)).byShop[shop].refreshCalls).toBe(1);
  });
});
