// Negative controls: each case removes or bypasses exactly one defensive layer and
// shows the outcome the defended test (authz.integration.test.ts) rules out.
// Nothing here changes src/. Every control uses the lab's synthetic data, its
// disposable database and in-process fakes; no external host is contacted.
import { createHmac, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import pino from 'pino';
import { acceptDelivery } from '../src/webhook';
import { authenticate } from '../src/jwt';
import { imageSize } from '../src/image';
import { withinShop } from '../src/tenant';
import { database, identity, now, settings } from './fixture';

let fixture: Awaited<ReturnType<typeof database>>;
beforeAll(async () => { fixture = await database(); });
afterAll(async () => { await fixture?.stop(); });

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

it('C1 (T1): a tenant taken from the request instead of the token reads another shop\'s order', async () => {
  // Defended: the shop comes from the verified identity. Control: a client-chosen shop.
  const clientChosenShop = 'blue'; // e.g. ?shop=blue sent by a user of shop amber
  const row = await withinShop(fixture.db, clientChosenShop, async client =>
    (await client.query('SELECT description FROM orders WHERE shop_id = $1 AND id = $2',
      [clientChosenShop, 'sample'])).rows[0]);
  expect(row).toEqual({ description: 'Berry' }); // amber's user now sees blue's order
});

it('C2 (T2): without the per-transaction tenant setting an unfiltered query depends on whatever context is set', async () => {
  // Control A: no context at all, so the policy matches nothing (fail closed, but proves RLS does the filtering).
  expect((await fixture.db.query('SELECT description FROM orders')).rows).toEqual([]);
  // Control B: context taken from the wrong place shows the policy trusts app.shop_id completely.
  const rows = await withinShop(fixture.db, 'blue', async client =>
    (await client.query('SELECT description FROM orders ORDER BY description')).rows);
  expect(rows).toEqual([{ description: 'Berry' }]);
  const amber = await withinShop(fixture.db, 'amber', async client =>
    (await client.query('SELECT description FROM orders ORDER BY description')).rows);
  expect(amber).toEqual([{ description: 'Apricot' }, { description: 'Citrus' }]);
});

it('C3 (T3): without the server-side role guard nothing else stops a staff refund', async () => {
  // The database grant allows UPDATE (refunded) for the runtime role; roles live only in the guard.
  const updated = await withinShop(fixture.db, 'amber', async client =>
    (await client.query("UPDATE orders SET refunded = true WHERE shop_id = 'amber' AND id = 'sample' RETURNING refunded")).rows);
  expect(updated).toEqual([{ refunded: true }]);
  await withinShop(fixture.db, 'amber', client =>
    client.query("UPDATE orders SET refunded = false WHERE shop_id = 'amber' AND id = 'sample'"));
});

it('C4 (T4): rejected tokens still carry a valid signature, so only the claim checks stop them', async () => {
  const lab = settings(fixture.db, 'amber');
  const jwks = await (await lab.trust.keys(new URL('https://unused.invalid'),
    { redirect: 'manual', signal: AbortSignal.timeout(1000) })).json() as { keys: JsonWebKey[] };
  const { kty, n, e } = jwks.keys[0];
  const key = createPublicKey({ key: { kty, n, e }, format: 'jwk' });
  for (const [name, token] of [
    ['audience', identity('amber', 'staff', { aud: 'another-app' })],
    ['issuer', identity('amber', 'staff', { iss: 'https://other.example.test' })],
    ['expired', identity('amber', 'staff', { exp: now })],
    ['future', identity('amber', 'staff', { nbf: now + 1 })],
    ['other tenant', identity('blue')],
  ] as const) {
    const [head, data, signature] = token.split('.');
    // Control: signature-only verification accepts every one of these tokens.
    expect({ name, signed: verify('RSA-SHA256', Buffer.from(head + '.' + data), key,
      Buffer.from(signature, 'base64url')) }).toEqual({ name, signed: true });
    // Defended: the full profile rejects it.
    await expect(authenticate('Bearer ' + token, lab.trust, lab.clock)).rejects.toBeDefined();
  }
});

it('C5 (T5): a key transport that follows a redirect and hides it makes a foreign signer trusted', async () => {
  const foreign = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const lab = settings(fixture.db, 'amber');
  // Control transport: ignores redirect: 'manual' and returns the redirected document as a plain 200.
  lab.trust.keys = async () => Response.json({
    keys: [{ ...foreign.publicKey.export({ format: 'jwk' }), kid: 'lab', alg: 'RS256', use: 'sig' }],
  });
  const head = encode({ typ: 'JWT', alg: 'RS256', kid: 'lab' });
  const data = encode({ iss: lab.trust.issuer, aud: lab.trust.audience, exp: now + 60,
    sub: 'owner', shop: 'amber', role: 'owner' });
  const token = head + '.' + data + '.' + sign('RSA-SHA256', Buffer.from(head + '.' + data),
    foreign.privateKey).toString('base64url');
  // The verifier trusts whatever key source it is given: the redirect must be refused by the transport (T5).
  await expect(authenticate('Bearer ' + token, lab.trust, lab.clock))
    .resolves.toEqual({ sub: 'owner', shop: 'amber', role: 'owner' });
});

it('C6 (T6): a stale or repeated delivery still has a valid MAC, so only the window and the receipt key stop it', async () => {
  const lab = settings(fixture.db, 'amber');
  const body = Buffer.from('{ "state": "paid" }');
  const mac = (id: string, time: number) =>
    createHmac('sha256', lab.signingKey).update(time + '.' + id + '.').update(body).digest('hex');
  // Control A: a clock that does not enforce the 300 s window accepts a 301 s old delivery.
  const stale = now - 301;
  await expect(acceptDelivery({ ...lab, clock: () => stale }, body, 'stale', String(stale), mac('stale', stale)))
    .resolves.toBeUndefined();
  await expect(acceptDelivery(lab, body, 'stale-2', String(stale), mac('stale-2', stale))).rejects.toBeDefined();
  // Control B: the replayed request is byte-identical and its MAC verifies again; the receipts key is what refuses it.
  await expect(acceptDelivery(lab, body, 'once', String(now), mac('once', now))).resolves.toBeUndefined();
  expect(mac('once', now)).toBe(mac('once', now));
  await expect(acceptDelivery(lab, body, 'once', String(now), mac('once', now))).rejects.toBeDefined();
});

it('C7 (T7): merging the request body into the identity would promote the caller', () => {
  const principal = { sub: 'staff', shop: 'amber', role: 'staff' as const };
  const body = { displayName: 'Fern', role: 'owner' };
  // Control: the common shortcut of spreading the body over server-managed state.
  expect({ ...principal, ...body }.role).toBe('owner');
  // Defended handler (T7) reads only displayName and answers with the signed role.
});

it('C8 (T8): the image transport has no destination policy of its own', async () => {
  const lab = settings(fixture.db, 'amber');
  const url = new URL('https://images.example.test/sample.png');
  // Control: calling the transport directly with a private, metadata-like destination succeeds.
  const direct = await lab.images.read({ scope: 'private', pin: 'synthetic-metadata' }, url, { redirect: 'manual' });
  expect(direct.status).toBe(200);
  // Defended: imageSize refuses the same resolution before the transport is reached.
  lab.images.resolve = async () => [{ scope: 'private', pin: 'synthetic-metadata' }];
  await expect(imageSize(lab.images, url.href)).rejects.toBeDefined();
});

it('C9 (T9): a logger that serializes request headers writes the bearer token', () => {
  const lines: string[] = [];
  const log = pino({ base: null, timestamp: false }, { write: (line: string) => { lines.push(line); } });
  const token = identity('amber');
  // Control: the frequent "log the request" pattern.
  log.info({ event: 'request.completed', headers: { authorization: 'Bearer ' + token } });
  expect(lines.join('')).toContain(token);
  // Defended audit middleware (T9) logs only event and status.
});
