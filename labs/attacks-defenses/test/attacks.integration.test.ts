import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { site } from '../src/app';
import { maxBytes } from '../src/policies';
import { Limits, Login, minimumFailureMs, windowMs } from '../src/session';
import { fixture } from './fixture';
import { findByPredicate, naiveLogin, productsByConcatenation, productsBySort } from './naive';

let lab: Awaited<ReturnType<typeof fixture>>;
beforeAll(async () => { lab = await fixture(); }, 240_000);
afterAll(async () => { if (lab) await lab.close(); });

function json(value: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}
async function denied(route: string, init: RequestInit = {}, status = 400) {
  const before = await lab.state();
  const response = await lab.request(route, init);
  expect(response.status).toBe(status);
  await response.arrayBuffer();
  expect(await lab.state()).toEqual(before);
}

test('A1 defended: bind category as data and choose a server-side order expression', async () => {
  const result = await lab.request('/products?category=food&sort=name');
  expect(await result.json()).toEqual([{ id: 2, name: 'Berry' }, { id: 1, name: 'Citrus' }]);
  const literal = await lab.request('/products?' + new URLSearchParams({ category: "Chef's selection" }));
  expect(await literal.json()).toEqual([]);
  await denied('/products?sort=season');
  const injected = await lab.request('/products?' + new URLSearchParams({ category: "x' OR '1'='1" }));
  expect(await injected.json()).toEqual([]);
  // Longer than the 48-character category bound, so it is refused before any query.
  await denied('/products?' + new URLSearchParams({ category: "x' UNION SELECT id, internal_cost::text FROM products --" }));
});
test('A1 control: a concatenated category returns every row and then internal costs', async () => {
  expect(await productsByConcatenation(lab.settings.db, "x' OR '1'='1")).toEqual([
    { id: 1, name: 'Citrus' }, { id: 2, name: 'Berry' }, { id: 3, name: 'Apron' },
  ]);
  const leaked = await productsByConcatenation(lab.settings.db,
    "x' UNION SELECT id, internal_cost::text FROM products --");
  // The comment marker also removes ORDER BY, so sort before comparing.
  expect(leaked.sort((a, b) => a.id - b.id)).toEqual([{ id: 1, name: '8' }, { id: 2, name: '5' }, { id: 3, name: '4' }]);
});

test('A2 defended: reject unknown sort, filter and direction', async () => {
  const result = await lab.request('/products?category=food&sort=id&direction=desc');
  expect(await result.json()).toEqual([{ id: 2, name: 'Berry' }, { id: 1, name: 'Citrus' }]);
  await denied('/products?sort=internal_cost');
  await denied('/products?direction=sideways');
  await denied('/products?season=winter');
  await denied('/products?' + new URLSearchParams({ sort: 'name; DROP TABLE products' }));
});
test('A2 control: an unchecked sort key orders by a hidden column and reaches the SQL parser', async () => {
  const byCost = await productsBySort(lab.settings.db, 'internal_cost');
  expect(byCost.map(row => row.id)).toEqual([3, 2, 1]);
  // The read-only role is the only thing that stops the stacked statement here.
  await expect(productsBySort(lab.settings.db, 'name; DROP TABLE products')).rejects.toThrow(/owner/);
  expect((await lab.state()).catalog).toHaveLength(3);
});

test('A3 defended: accept only scalar credentials before the MongoDB lookup', async () => {
  const before = await lab.state();
  await denied('/session', json({ account: 'reader', password: { format: 'text' } }));
  await denied('/session', json({ account: ['reader'], password: null }));
  await denied('/session', json({ account: 'reader', password: { $ne: null } }));
  await denied('/session', json({ account: { $gt: '' }, password: 'guess' }));
  const valid = await lab.request('/session', json(lab.credentials));
  expect(valid.status).toBe(200);
  expect(await valid.json()).toEqual({ csrf: expect.any(String) });
  expect(await lab.state()).toEqual(before);
});
test('A3 control: an operator object in the predicate matches without the password', async () => {
  const match = await findByPredicate(lab.users, { account: 'reader', password: { $ne: null } });
  expect(match?.account).toBe('reader');
  expect(await findByPredicate(lab.users, { account: 'reader', password: 'wrong' })).toBeNull();
});

test('A4 defended: preview a nested patch without inherited settings', async () => {
  const preview = await lab.request('/settings', json({ display: { density: 2 } }));
  expect(await preview.json()).toEqual({ display: { theme: 'light', density: 2 } });
  await denied('/settings', json({ display: ['bad shape'] }));
  const polluted = await lab.request('/settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: '{"display":{"density":2},"__proto__":{"isAdmin":true}}',
  });
  expect(await polluted.json()).toEqual({ display: { theme: 'light', density: 2 } });
  expect(({} as { isAdmin?: boolean }).isAdmin).toBeUndefined();
});
// A4 control: test/negative-control.test.ts

test('A5 defended: check the length bound before matching a slug', async () => {
  const start = performance.now();
  const valid = await lab.request('/slug?value=' + 'a'.repeat(48));
  expect(await valid.json()).toEqual({ valid: true });
  await denied('/slug?value=' + 'a'.repeat(49));
  await denied('/slug?value=two+words');
  await denied('/slug?value=' + 'a'.repeat(40) + '!');
  expect(performance.now() - start).toBeLessThan(5_000);
});
// A5 control: test/negative-control.test.ts

test('A6 defended: expose only simple text filenames from the downloads directory', async () => {
  const file = await lab.request('/download?name=guide.txt');
  expect(await file.text()).toBe('fixture');
  await denied('/download?name=unfinished');
  await denied('/download?name=notes/guide.txt');
  for (const name of ['../uploads', '../../etc/passwd', '..%2Fguide.txt', '/etc/passwd'])
    await denied('/download?name=' + encodeURIComponent(name));
});
// A6 control: test/negative-control.test.ts

test('A7 defended: require size and PNG signature before making a server-side name', async () => {
  function binary(body: Buffer): RequestInit {
    return {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'given.png' },
      body: new Uint8Array(body),
    };
  }
  await denied('/upload', binary(Buffer.from('plain note')));
  await denied('/upload', binary(Buffer.alloc(maxBytes + 1)), 413);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const accepted = await lab.request('/upload', binary(image));
  expect(accepted.status).toBe(201);
  const { name } = await accepted.json() as { name: string };
  expect(name).toMatch(/^[a-f0-9-]{36}\.png$/);
  expect(await readFile(join(lab.settings.uploads, name))).toEqual(image);
  const planted = binary(image);
  (planted.headers as Record<string, string>)['X-Filename'] = '../planted.png';
  const renamed = await lab.request('/upload', planted);
  expect(renamed.status).toBe(201);
  expect((await renamed.json() as { name: string }).name).toMatch(/^[a-f0-9-]{36}\.png$/);
  await expect(readFile(join(lab.settings.uploads, '..', 'planted.png'))).rejects.toThrow();
});
// A7 control: test/negative-control.test.ts

test('A8 defended: redirect only to a registered local destination', async () => {
  const result = await lab.request('/continue?next=/orders');
  expect(result.status).toBe(303);
  expect(result.headers.get('location')).toBe('/orders');
  await result.arrayBuffer();
  await denied('/continue?next=/archive');
  await denied('/continue?next=archive');
  for (const next of ['//evil.example.test', '/\\evil.example.test', 'https://evil.example.test/'])
    await denied('/continue?' + new URLSearchParams({ next }));
});
// A8 control: test/negative-control.test.ts

test('A9 defended: cookie writes need origin and CSRF proof; bearer is explicit', async () => {
  const session = await lab.request('/session', json(lab.credentials));
  expect(session.status).toBe(200);
  const issued = session.headers.get('set-cookie')!;
  for (const flag of ['SameSite=Lax', 'HttpOnly', 'Secure']) expect(issued.includes(flag)).toBe(true);
  const { csrf } = await session.json() as { csrf: string };
  const cookie = issued.split(';')[0];
  const method = 'POST';
  const proof = { cookie, 'x-csrf-token': csrf };
  await denied('/revision/cookie', { method, headers: { cookie, origin: site } }, 403);
  await denied('/revision/cookie', { method, headers: { ...proof, origin: 'https://other.example.test' } }, 403);
  await denied('/revision/bearer', { method, headers: { cookie } }, 401);
  const before = lab.settings.revisions;
  const first = await lab.request('/revision/cookie', { method, headers: { ...proof, origin: site } });
  expect(await first.json()).toEqual({ revision: before + 1 });
  const second = await lab.request('/revision/bearer', {
    method, headers: { authorization: 'Bearer ' + lab.settings.bearer },
  });
  expect(await second.json()).toEqual({ revision: before + 2 });
});
// A9 control: test/negative-control.test.ts

test('A10 defended: allow credentialed reads only from the registered origin', async () => {
  const before = await lab.state();
  const trusted = await lab.request('/message?label=info', { headers: { origin: site } });
  expect(trusted.headers.get('access-control-allow-origin')).toBe(site);
  expect(trusted.headers.get('access-control-allow-credentials')).toBe('true');
  expect(await trusted.json()).toEqual({ label: 'info' });
  const other = await lab.request('/message?label=info', { headers: { origin: 'https://other.example.test' } });
  expect(other.headers.get('access-control-allow-origin')).toBeNull();
  expect(other.headers.get('access-control-allow-credentials')).toBeNull();
  expect(await other.json()).toEqual({ label: 'info' });
  expect(await lab.state()).toEqual(before);
});
// A10 control: test/negative-control.test.ts

test('A11 defended: separate account and IP limits, uniform failure contract', async () => {
  const limits = new Limits();
  expect(['a', 'b', 'c'].every(ip => limits.take('first', ip, 0))).toBe(true);
  expect(limits.take('first', 'd', 0)).toBe(false);
  expect(['a','b','c','d','e','f'].every(name => limits.take(name, 'one', 0))).toBe(true);
  expect(limits.take('last', 'one', 0)).toBe(false);
  expect(limits.take('first', 'one', windowMs)).toBe(true);

  const before = await lab.state();
  const failures = [];
  for (const account of [lab.credentials.account, 'not-registered']) {
    const started = performance.now();
    const result = await lab.request('/session', json({ account, password: randomBytes(24).toString('hex') }));
    expect(result.status).toBe(401);
    failures.push(await result.json());
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(minimumFailureMs - 5);
    expect(elapsed).toBeLessThan(5_000);
  }
  expect(failures[0]).toEqual(failures[1]);
  expect(await lab.state()).toEqual(before);

  // A fresh service, so the app's shared budget is untouched.
  const login = new Login(lab.users, { account: 'placeholder', salt: 'x', digest: '00'.repeat(32) });
  const attempt = { account: lab.credentials.account, password: 'wrong' };
  for (let i = 0; i < 3; i++) await expect(login.verify(attempt, '192.0.2.1')).rejects.toMatchObject({ status: 401 });
  await expect(login.verify(attempt, '192.0.2.2')).rejects.toMatchObject({ status: 429 });
});
test('A11 control: no budget and distinct answers allow unlimited guesses and account discovery', async () => {
  const results = [];
  for (let i = 0; i < 10; i++) results.push(await naiveLogin(lab.users, lab.credentials.account, 'guess-' + i));
  expect(results.every(r => r.status === 401)).toBe(true);
  expect(await naiveLogin(lab.users, 'not-registered', 'guess')).toEqual({ status: 404, message: 'Unknown account' });
  expect(results[0]).toEqual({ status: 401, message: 'Wrong password' });
});

test('A12 defended: send JSON as data and encode HTML text under a restrictive CSP', async () => {
  const before = await lab.state();
  const label = 'Tea & cake, 3 < 4';
  const query = '?' + new URLSearchParams({ label });
  const api = await lab.request('/message' + query);
  expect(api.headers.get('content-type')).toMatch(/^application\/json/);
  expect(api.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await api.json()).toEqual({ label });
  const page = await lab.request('/page' + query);
  expect(page.headers.get('content-type')).toMatch(/^text\/html/);
  expect(page.headers.get('content-security-policy')).toBe("default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  expect(await page.text()).toBe('<p>Tea &amp; cake, 3 &lt; 4</p>');
  const script = await lab.request('/page?' + new URLSearchParams({ label: '<script>alert(1)</script>' }));
  expect(await script.text()).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
  expect(await lab.state()).toEqual(before);
});
// A12 control: test/negative-control.test.ts
