// Negative controls that need no database: each test removes one defence (see test/naive)
// and shows the payload succeeds, then checks the src/ defence stops the same payload.
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { site } from '../src/app';
import { downloadPath, htmlText, localDestination, mergeSettings, uploadName, validSlug } from '../src/policies';
import { naiveApp } from './naive/app';
import { naiveDestination, naiveDownload, naiveMerge, naiveSlug, naiveUpload, regexWithin } from './naive';

const pollution = '{"display":{"density":2},"__proto__":{"isAdmin":true}}';

test('A4 control: a naive recursive merge writes "__proto__" into Object.prototype', () => {
  try {
    naiveMerge({}, JSON.parse(pollution));
    expect(({} as { isAdmin?: boolean }).isAdmin).toBe(true);
  } finally {
    delete (Object.prototype as { isAdmin?: boolean }).isAdmin;
  }
  const merged = mergeSettings({}, JSON.parse(pollution));
  expect(({} as { isAdmin?: boolean }).isAdmin).toBeUndefined();
  expect(Object.keys(merged)).toEqual(['display']);
});

test('A5 control: a nested quantifier backtracks past the timeout on a 41-character input', () => {
  const input = 'a'.repeat(40) + '!';
  expect(regexWithin(naiveSlug, 'summer-sale', 200)).toBe('matched');
  // vm's timeout interrupts the match, so the suite cannot hang.
  expect(regexWithin(naiveSlug, input, 200)).toBe('timeout');
  expect(regexWithin('^[a-z][a-z0-9-]*$', input, 200)).toBe('rejected');
  expect(validSlug(input)).toBe(false);
});

describe('file controls', () => {
  let root: string;
  let downloads: string;
  let uploads: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'atlas-lab12-control-'));
    downloads = join(root, 'downloads');
    uploads = join(root, 'uploads');
    await mkdir(downloads);
    await mkdir(uploads);
    await writeFile(join(downloads, 'guide.txt'), 'fixture');
    await writeFile(join(root, 'outside.txt'), 'outside the download root');
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  test('A6 control: joining the client name reads a file outside the root', async () => {
    expect(await naiveDownload(downloads, '../outside.txt')).toBe('outside the download root');
    for (const name of ['../outside.txt', '..\\outside.txt', join(root, 'outside.txt')])
      await expect(downloadPath(downloads, name)).rejects.toThrow();
    expect(await readFile(await downloadPath(downloads, 'guide.txt'), 'utf8')).toBe('fixture');
  });

  test('A7 control: a trusted file name and declared type plant a non-image outside uploads', async () => {
    const target = await naiveUpload(uploads, '../planted.txt', 'image/png', Buffer.from('not an image'));
    expect(dirname(target)).toBe(root);
    expect(await readFile(join(root, 'planted.txt'), 'utf8')).toBe('not an image');
    expect(await readdir(uploads)).toEqual([]);
    expect(() => uploadName(Buffer.from('not an image'))).toThrow();
  });
});

test('A8 control: an unchecked "next" sends the browser to another origin', () => {
  for (const next of ['//evil.example.test/login', '/\\evil.example.test/login', 'https://evil.example.test/']) {
    expect(new URL(naiveDestination(next), site).origin).toBe('https://evil.example.test');
    expect(() => localDestination(next)).toThrow();
  }
  expect(localDestination('/orders')).toBe('/orders');
});

describe('HTTP controls on a test-only app', () => {
  const cookie = 'sid=control';
  let lab: Awaited<ReturnType<typeof naiveApp>>;
  let reflecting: Awaited<ReturnType<typeof naiveApp>>;
  beforeAll(async () => {
    lab = await naiveApp(cookie, false);
    reflecting = await naiveApp(cookie, true);
  });
  afterAll(async () => { await lab?.close(); await reflecting?.close(); });

  test('A9 control: without Origin and CSRF checks, a cross-site cookie write succeeds', async () => {
    const forged = await lab.request('/revision/cookie', {
      method: 'POST', headers: { cookie, origin: 'https://evil.example.test' },
    });
    expect(forged.status).toBe(200);
    expect(await forged.json()).toEqual({ revision: 1 });
  });

  test('A10 control: reflecting Origin with credentials grants any site a credentialed read', async () => {
    const evil = 'https://evil.example.test';
    const reflected = await reflecting.request('/message?label=info', { headers: { origin: evil, cookie } });
    expect(reflected.headers.get('access-control-allow-origin')).toBe(evil);
    expect(reflected.headers.get('access-control-allow-credentials')).toBe('true');
    await reflected.arrayBuffer();
    const allowlisted = await lab.request('/message?label=info', { headers: { origin: evil, cookie } });
    expect(allowlisted.headers.get('access-control-allow-origin')).toBeNull();
    await allowlisted.arrayBuffer();
  });

  test('A12 control: concatenated HTML returns a live script element with no CSP', async () => {
    const label = '<script>alert(1)</script>';
    const page = await lab.request('/page?' + new URLSearchParams({ label }));
    expect(await page.text()).toBe('<p><script>alert(1)</script></p>');
    expect(page.headers.get('content-security-policy')).toBeNull();
    expect(htmlText(label)).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
