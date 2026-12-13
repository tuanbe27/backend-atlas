import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { config, isRunId, isShop, required } from '../shared/config';
import { exchangeGrant, offlineType, type TokenPair } from '../shared/shopify';

type Pair = { data: TokenPair; accessUntil: number; refreshUntil: number; successor?: string; predecessor?: string };
type ShopState = {
  legacy: string; exchanged?: { until: number; pair: Pair };
  pairs: Map<string, Pair>; exchangeCalls: number; replays: number; refreshCalls: number;
  tokensSeenInRefresh: Set<string>; failOnce: Set<string>;
};
const runs = new Map<string, { expiresAt: number; shops: Map<string, ShopState> }>();
// The only full-token test inventory goes over parent-child IPC, never HTTP, disk or stdout.
const testInventory = config.labMode && process.env.NODE_ENV === 'test' && process.send ? new Set<string>() : undefined;
function track(value: string) { testInventory?.add(value); return value; }
if (testInventory) process.on('message', (msg) => {
  if (msg === 'test-token-inventory') process.send?.({ tokens: [...testInventory] });
});
const digest = (data: string) => createHash('sha256').update(data).digest();
const expectedId = digest(required('SHOPIFY_CLIENT_ID'));
const expectedSecret = digest(required('SHOPIFY_CLIENT_SECRET'));
const credentialsMatch = (body: Record<string, unknown>) =>
  typeof body.client_id === 'string' && typeof body.client_secret === 'string'
  && timingSafeEqual(digest(body.client_id), expectedId) && timingSafeEqual(digest(body.client_secret), expectedSecret);
const cleanup = () => {
  const now = Date.now();
  for (const [id, run] of runs) if (now >= run.expiresAt) runs.delete(id);
};
setInterval(cleanup, 10_000).unref();
function prune(shop: ShopState) {
  const now = Date.now();
  for (const [key, pair] of shop.pairs) {
    if (pair.accessUntil <= now && pair.refreshUntil <= now) {
      shop.pairs.delete(key);
      shop.tokensSeenInRefresh.delete(key);
      shop.failOnce.delete(key);
    }
  }
}
function issue(shop: ShopState): Pair | undefined {
  if (shop.pairs.size >= config.fakePairLimit) return undefined;
  const data = {
    access_token: track('sr_access_' + randomBytes(20).toString('hex')),
    refresh_token: track('sr_refresh_' + randomBytes(20).toString('hex')),
    expires_in: config.accessTtlS, refresh_token_expires_in: config.refreshTtlS,
  };
  const now = Date.now();
  const pair = { data, accessUntil: now + data.expires_in * 1000, refreshUntil: now + data.refresh_token_expires_in * 1000 };
  shop.pairs.set(data.refresh_token, pair);
  return pair;
}
function send(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function read(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256 * 1024) throw new Error('request too large');
    chunks.push(chunk);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid request');
  return value as Record<string, unknown>;
}
function seed(res: ServerResponse, body: Record<string, unknown>) {
  if (!credentialsMatch(body)) return send(res, 401, { error: 'invalid_client' });
  const { runId, expiresAt, shops } = body;
  if (!isRunId(runId) || typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()
    || expiresAt > Date.now() + 86400_000 || !Array.isArray(shops) || shops.length < 1 || shops.length > 1000) {
    return send(res, 400, { error: 'invalid_request' });
  }
  if (runs.has(runId)) return send(res, 409, { error: 'already_seeded' });
  if (runs.size >= config.fakeMaxRuns) return send(res, 503, { error: 'capacity' });
  const map = new Map<string, ShopState>();
  for (const entry of shops) {
    if (!entry || !isShop(entry.shop) || typeof entry.legacyToken !== 'string' || !/^sr_legacy_[a-f0-9]{40}$/.test(entry.legacyToken)
        || map.has(entry.shop)) return send(res, 400, { error: 'invalid_request' });
    map.set(entry.shop, { legacy: entry.legacyToken, pairs: new Map(), exchangeCalls: 0, replays: 0,
      refreshCalls: 0, tokensSeenInRefresh: new Set(), failOnce: new Set() });
  }
  for (const { legacy } of map.values()) track(legacy);
  runs.set(runId, { expiresAt, shops: map });
  return send(res, 201, { ok: true });
}
function validAccess(shop: ShopState, token: unknown) {
  if (typeof token !== 'string') return false;
  if (!shop.exchanged && shop.legacy === token) return true;
  return [...shop.pairs.values()].some(p => p.data.access_token === token && p.accessUntil > Date.now());
}
function stats(res: ServerResponse, runId: string) {
  const run = runs.get(runId);
  if (!run) return send(res, 404, { error: 'not_found' });
  const byShop = Object.fromEntries([...run.shops].map(([shop, s]) => [shop, {
    exchangeCalls: s.exchangeCalls, replays: s.replays, refreshCalls: s.refreshCalls,
    distinctRefreshTokens: s.tokensSeenInRefresh.size,
    validTokens: Number(!s.exchanged) + [...s.pairs.values()].filter(p => p.accessUntil > Date.now()).length,
  }]));
  return send(res, 200, { byShop });
}
async function handle(req: IncomingMessage, res: ServerResponse) {
  cleanup();
  const path = req.url ?? '';
  if (req.method === 'GET' && path === '/health') return send(res, 200, { status: 'ok' });
  if (path.startsWith('/__lab/')) {
    const match = /^\/__lab\/runs\/([a-f0-9-]+)\/stats$/.exec(path);
    if (config.labMode && req.method === 'GET' && match) return stats(res, match[1]);
    return send(res, 404, { error: 'not_found' });
  }
  const mode = req.headers['x-lab-fail-mode'];
  if (mode !== undefined && (!config.labMode || (mode !== 'refresh-invalid' && mode !== 'refresh-5xx-once'))) {
    return send(res, 400, { error: 'invalid_request' });
  }
  if (req.method !== 'POST') return send(res, 404, { error: 'not_found' });
  if (path === '/internal/seed') return seed(res, await read(req));
  if (path !== '/admin/api/graphql.json' && path !== '/admin/oauth/access_token') return send(res, 404, { error: 'not_found' });
  const runId = req.headers['x-lab-run-id'], name = req.headers['x-lab-shop'];
  const shop = isRunId(runId) && isShop(name) ? runs.get(runId)?.shops.get(name) : undefined;
  if (!shop) return send(res, 401, { error: 'invalid_request' });
  const body = await read(req);
  prune(shop);
  if (path === '/admin/api/graphql.json') {
    if (!validAccess(shop, req.headers['x-shopify-access-token'])) return send(res, 401, { error: 'invalid_request' });
    if (typeof body.query !== 'string' || !/^\s*(?:query\s*)?\{\s*shop\s*\{\s*name\s*\}\s*\}\s*$/.test(body.query))
      return send(res, 400, { error: 'invalid_request' });
    return send(res, 200, { data: { shop: { name } } });
  }
  if (!credentialsMatch(body)) return send(res, 401, { error: 'invalid_client' });
  if (body.grant_type === exchangeGrant) {
    if (body.subject_token !== shop.legacy || body.subject_token_type !== offlineType || body.requested_token_type !== offlineType
        || (body.expiring !== 1 && body.expiring !== '1')) return send(res, 400, { error: 'invalid_subject_token' });
    if (shop.exchanged) {
      if (shop.exchanged.until <= Date.now()) return send(res, 400, { error: 'invalid_subject_token' });
      shop.replays++;
      return send(res, 200, shop.exchanged.pair.data);
    }
    const pair = issue(shop);
    if (!pair) return send(res, 503, { error: 'capacity' });
    shop.exchangeCalls++;
    shop.exchanged = { until: Date.now() + config.recoveryWindowMs, pair };
    return send(res, 200, pair.data);
  }
  if (body.grant_type !== 'refresh_token' || typeof body.refresh_token !== 'string') {
    return send(res, 400, { error: 'invalid_request' });
  }
  shop.refreshCalls++;
  const token = body.refresh_token;
  const pair = shop.pairs.get(token);
  if (!pair) return send(res, 401, { error: 'invalid_request' });
  shop.tokensSeenInRefresh.add(token);
  if (mode === 'refresh-invalid' || pair.refreshUntil <= Date.now()) return send(res, 401, { error: 'invalid_request' });
  if (mode === 'refresh-5xx-once' && !shop.failOnce.has(token)) {
    shop.failOnce.add(token);
    return send(res, 503, { error: 'unavailable' });
  }
  if (pair.predecessor) {
    const old = shop.pairs.get(pair.predecessor);
    if (old) old.refreshUntil = 0;
  }
  // A lost response can be recovered by retrying the still-active old token.
  const replay = pair.successor ? shop.pairs.get(pair.successor) : undefined;
  if (replay && replay.refreshUntil > Date.now()) return send(res, 200, replay.data);
  const successor = issue(shop);
  if (!successor) return send(res, 503, { error: 'capacity' });
  successor.predecessor = token;
  pair.successor = successor.data.refresh_token;
  return send(res, 200, successor.data);
}
const server = createServer((req, res) => {
  void handle(req, res).catch(() => {
    if (!res.headersSent) send(res, 400, { error: 'invalid_request' });
    else res.end();
  });
});
server.listen(config.fakePort, config.host, () => {
  const address = server.address();
  if (address && typeof address !== 'string') {
    process.send?.({ fakePort: address.port });
    process.stdout.write('fake Shopify listening\n');
  }
});
