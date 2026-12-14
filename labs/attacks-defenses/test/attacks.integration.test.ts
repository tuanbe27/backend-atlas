import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { site } from '../src/app';
import { maxBytes } from '../src/policies';
import { Limits, minimumFailureMs, windowMs } from '../src/session';
import { fixture } from './fixture';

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
});
test.todo('A1 control');

test('A2 defended: reject unknown sort, filter and direction', async () => {
  const result = await lab.request('/products?category=food&sort=id&direction=desc');
  expect(await result.json()).toEqual([{ id: 2, name: 'Berry' }, { id: 1, name: 'Citrus' }]);
  await denied('/products?sort=internal_cost');
  await denied('/products?direction=sideways');
  await denied('/products?season=winter');
});
test.todo('A2 control');

test('A3 defended: accept only scalar credentials before the MongoDB lookup', async () => {
  const before = await lab.state();
  await denied('/session', json({ account: 'reader', password: { format: 'text' } }));
  await denied('/session', json({ account: ['reader'], password: null }));
  const valid = await lab.request('/session', json(lab.credentials));
  expect(valid.status).toBe(200);
  expect(await valid.json()).toEqual({ csrf: expect.any(String) });
  expect(await lab.state()).toEqual(before);
});
test.todo('A3 control');

test('A4 defended: preview a nested patch without inherited settings', async () => {
  const preview = await lab.request('/settings', json({ display: { density: 2 } }));
  expect(await preview.json()).toEqual({ display: { theme: 'light', density: 2 } });
  await denied('/settings', json({ display: ['bad shape'] }));
});
test.todo('A4 control');

test('A5 defended: check the length bound before matching a slug', async () => {
  const start = performance.now();
  const valid = await lab.request('/slug?value=' + 'a'.repeat(48));
  expect(await valid.json()).toEqual({ valid: true });
  await denied('/slug?value=' + 'a'.repeat(49));
  await denied('/slug?value=two+words');
  expect(performance.now() - start).toBeLessThan(5_000);
});
test.todo('A5 control');

test('A6 defended: expose only simple text filenames from the downloads directory', async () => {
  const file = await lab.request('/download?name=guide.txt');
  expect(await file.text()).toBe('fixture');
  await denied('/download?name=unfinished');
  await denied('/download?name=notes/guide.txt');
});
test.todo('A6 control');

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
});
test.todo('A7 control');

test('A8 defended: redirect only to a registered local destination', async () => {
  const result = await lab.request('/continue?next=/orders');
  expect(result.status).toBe(303);
  expect(result.headers.get('location')).toBe('/orders');
  await result.arrayBuffer();
  await denied('/continue?next=/archive');
  await denied('/continue?next=archive');
});
test.todo('A8 control');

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
test.todo('A9 control');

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
test.todo('A10 control');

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
});
test.todo('A11 control');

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
  expect(await lab.state()).toEqual(before);
});
test.todo('A12 control');
