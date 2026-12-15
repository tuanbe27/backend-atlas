import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { createApp } from '../src/api';
import { validHeader } from '../src/jwt';
import { Lab, Scope } from '../src/ports';
import { withinShop } from '../src/tenant';
import { database, identity, now, settings } from './fixture';

import { DefenseTrace } from './trace';

let trace: DefenseTrace | undefined;
let fixture: Awaited<ReturnType<typeof database>>;
const apps: INestApplication[] = [];

beforeAll(async () => {
  fixture = await database();
  if (process.env.TRACE_EXPORT_DIR) trace = new DefenseTrace(process.env.TRACE_EXPORT_DIR, fixture);
});
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
afterAll(async () => {
  try { trace?.finish(); } finally { await fixture?.stop(); }
});

async function boot(lab: Lab) {
  const app = await createApp(lab);
  apps.push(app);
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  return async (path: string, token: string | null, options: RequestInit = {}) => {
    const headers = new Headers(options.headers);
    if (token) headers.set('authorization', 'Bearer ' + token);
    if (options.body) headers.set('content-type', 'application/json');
    const response = await fetch(origin + path, { ...options, headers });
    const data = await response.text();
    if (trace) await trace.response(lab.trust.shop, response.status, path.split('/').pop()!);
    return { status: response.status, body: data ? JSON.parse(data) : null };
  };
}

it('T1 scopes the same local order number to each authenticated shop', async () => {
  for (const [shop, description] of [['amber', 'Apricot'], ['blue', 'Berry']]) {
    const request = await boot(settings(fixture.db, shop));
    const result = await request('/orders/sample', identity(shop));
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ id: 'sample', description, refunded: false });
    expect((await request('/orders/missing', identity(shop))).status).toBe(404);
  }
  // 'sale' exists only for amber. Blue gets the same 404 as for an id that exists nowhere.
  const amber = await boot(settings(fixture.db, 'amber'));
  expect((await amber('/orders/sale', identity('amber'))).body).toEqual({ id: 'sale', description: 'Citrus', refunded: false });
  const blue = await boot(settings(fixture.db, 'blue'));
  const crossTenant = await blue('/orders/sale', identity('blue'));
  expect(crossTenant).toEqual({ status: 404, body: expect.anything() });
  expect(crossTenant.body).toEqual((await blue('/orders/missing', identity('blue'))).body);
});

it('T2 enforces RLS on an unfiltered read and clears context on commit and rollback', async () => {
  const { db } = fixture;
  const metadata = await withinShop(db, 'blue', async client => {
    const { rows } = await client.query(`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced,
             relowner = r.oid AS owner, rolsuper AS superuser, rolbypassrls AS bypass
        FROM pg_class CROSS JOIN pg_roles r
        WHERE r.rolname = current_user AND pg_class.oid = 'orders'::regclass
    `);
    const visible = await client.query('SELECT description FROM orders');
    trace?.rls('blue', rows[0], visible.rows);
    expect(visible.rows).toEqual([{ description: 'Berry' }]);
    return rows;
  });
  expect(metadata).toEqual([{ enabled: true, forced: true, owner: false, superuser: false, bypass: false }]);
  expect((await db.query('SELECT id FROM orders')).rows).toEqual([]);
  await expect(withinShop(db, 'amber', async () => { throw new Error('cancel'); })).rejects.toThrow('cancel');
  expect((await db.query('SELECT id FROM orders')).rows).toEqual([]);
});

it('T3 checks the refund role on the server before updating a scoped order', async () => {
  const request = await boot(settings(fixture.db, 'amber'));
  const staff = identity('amber');
  const refund = (token: string) => request('/orders/sale/refund', token, { method: 'POST' });
  expect((await refund(staff)).status).toBe(403);
  expect((await request('/orders/sale', staff)).body.refunded).toBe(false);
  expect((await refund(identity('amber', 'owner'))).status).toBe(200);
  expect((await request('/orders/sale', staff)).body.refunded).toBe(true);
});

it('T4 accepts only the configured JWT profile and a matching tenant', async () => {
  const request = await boot(settings(fixture.db, 'amber'));
  const status = async (token: string | null) => (await request('/me', token)).status;
  expect(await status(identity('amber'))).toBe(200);
  expect(validHeader({ alg: 'none', typ: 'JWT', kid: 'lab' })).toBe(false);
  for (const [name, token] of [
    ['missing', null],
    ['audience', identity('amber', 'staff', { aud: 'another-app' })],
    ['issuer', identity('amber', 'staff', { iss: 'https://other.example.test' })],
    ['expired', identity('amber', 'staff', { exp: now })],
    ['future', identity('amber', 'staff', { nbf: now + 1 })],
    ['unknown key', identity('amber', 'staff', {}, 'retired')],
    ['untrusted signer', identity('amber', 'staff', {}, 'lab', true)],
  ] as const) {
    if (trace) trace.jwtCase = name;
    expect({ name, status: await status(token) }).toEqual({ name, status: 401 });
  }
  if (trace) trace.jwtCase = 'different tenant';
  expect(await status(identity('blue'))).toBe(403);
});

it('T5 refuses key redirects and key-service failures with no second request', async () => {
  const lab = settings(fixture.db, 'amber');
  const keys = jest.fn(lab.trust.keys);
  lab.trust.keys = keys;
  const request = await boot(lab);
  const status = async () => (await request('/me', identity('amber'))).status;
  keys.mockResolvedValueOnce(new Response(null, {
    status: 302, headers: { location: 'https://other.example.test/keys' },
  }));
  expect(await status()).toBe(401);
  expect(keys).toHaveBeenCalledTimes(1);
  expect(keys.mock.calls[0][0].href).toBe(lab.trust.issuer + '/.well-known/jwks.json');
  expect(keys.mock.calls[0][1].redirect).toBe('manual');
  expect(keys.mock.calls[0][1].signal).toBeDefined();
  keys.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await status()).toBe(401);
  keys.mockRejectedValueOnce(new Error('deadline elapsed'));
  expect(await status()).toBe(401);
  expect(keys).toHaveBeenCalledTimes(3);
  expect(await status()).toBe(200);
});

it('T6 binds raw bytes, ID and timestamp, recording a valid delivery once', async () => {
  const lab = settings(fixture.db, 'amber');
  const request = await boot(lab);
  const body = '{ "state": "paid" }';
  const submit = async (id: string, time: number, signature?: string, payload = body) => {
    const mac = createHmac('sha256', lab.signingKey).update(time + '.' + id + '.' + body).digest('hex');
    return (await request('/webhook', null, {
      method: 'POST', body: payload,
      headers: { 'x-time': String(time), 'x-event': id, 'x-signature': signature ?? mac },
    })).status;
  };
  expect(await submit('first', now, 'short')).toBe(401);
  expect(await submit('first', now, undefined, JSON.stringify(JSON.parse(body)))).toBe(401);
  expect(await submit('past', now - 301)).toBe(401);
  expect(await submit('future', now + 301)).toBe(401);
  if (trace) trace.deliveryCase = 'boundary';
  expect(await submit('limit', now - 300)).toBe(202);
  if (trace) trace.deliveryCase = 'concurrent';
  const pair = await Promise.all([submit('first', now), submit('first', now)]);
  expect(pair.sort()).toEqual([202, 409]);
  if (trace) trace.deliveryCase = 'replay';
  expect(await submit('first', now)).toBe(409);
});

it('T7 updates a display name without accepting server-managed profile fields', async () => {
  const request = await boot(settings(fixture.db, 'amber'));
  const token = identity('amber');
  const patch = (fields: object) => request('/me', token, { method: 'PATCH', body: JSON.stringify(fields) });
  const updated = await patch({ displayName: 'Fern', role: 'owner' });
  expect(updated.status).toBe(200);
  expect(updated.body).toEqual({ displayName: 'Fern', role: 'staff' });
  expect((await patch({ displayName: ' ' })).status).toBe(400);
  expect((await request('/me', token)).body).toEqual(updated.body);
});

it('T8 admits only an approved image host and pinned public resolution, never redirects', async () => {
  const lab = settings(fixture.db, 'amber');
  const resolve = jest.fn(lab.images.resolve);
  const read = jest.fn(lab.images.read);
  lab.images = { resolve, read };
  const request = await boot(lab);
  const host = 'images.example.test';
  const image = async (name = host) => (await request('/image', identity('amber'), {
    method: 'POST', body: JSON.stringify({ url: 'https://' + name + '/sample.png' }),
  })).status;
  expect(await image('unlisted.example.test')).toBe(400);
  expect(resolve).not.toHaveBeenCalled();
  for (const scope of ['loopback', 'private', 'link-local', 'unknown'] as Scope[]) {
    resolve.mockResolvedValueOnce([{ scope, pin: 'not-approved' }]);
    expect(await image()).toBe(400);
  }
  resolve.mockResolvedValueOnce([{ scope: 'public', pin: 'one' }, { scope: 'private', pin: 'two' }]);
  expect(await image()).toBe(400);
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/other.png' } }));
  expect(await image()).toBe(400);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0][2]).toEqual({ redirect: 'manual' });
  expect(await image()).toBe(200);
  expect(read.mock.calls[1][0]).toEqual({ scope: 'public', pin: 'approved-image-server' });
});

it('T9 emits structured decisions without identity, headers or raw errors', async () => {
  const lab = settings(fixture.db, 'amber');
  const lines: string[] = [];
  lab.writeLog = line => { lines.push(line); };
  const request = await boot(lab);
  const email = 'synthetic@example.test';
  const token = identity('amber', 'staff', { email });
  expect((await request('/me', token, { headers: { 'x-contact': email } })).status).toBe(200);
  lab.trust.keys = async () => { throw new Error('external error: ' + email); };
  expect((await request('/me', token)).status).toBe(401);
  const events = lines.map(line => JSON.parse(line));
  expect(events.map(event => event.status)).toEqual([200, 401]);
  for (const event of events) {
    expect(Object.keys(event).sort()).toEqual(['event', 'level', 'status']);
    expect(event.event).toBe('request.completed');
  }
  expect(lines.some(line => line.includes(token) || line.includes(email) || /authorization|bearer/i.test(line))).toBe(false);
});
