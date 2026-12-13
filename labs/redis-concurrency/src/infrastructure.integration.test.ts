import { startLab } from './test-support/lab';

let lab: Awaited<ReturnType<typeof startLab>>;
beforeAll(async () => { lab = await startLab({ slowQueryMs: 0 }); });
afterEach(async () => { if (lab) await lab.assertKeys(); });
afterAll(async () => { await lab?.close(); });

it('T9: all Redis state is run-scoped and expiring, and the second instance streams events', async () => {
  const runId = await lab.makeRun();
  const abort = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const route = `/runs/${runId}/shops/demo-shop`;
  try {
    const stream = await lab.request(1, `/runs/${runId}/events`, { signal: abort.signal });
    expect(stream.status).toBe(200);
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    reader = stream.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain(': ready');
    expect((await lab.request(0, route + '/summary')).status).toBe(200);
    expect((await lab.request(1, route + '/sync', { method: 'POST' })).status).toBe(200);
    expect((await lab.request(1, route + '/admin-calls', { method: 'POST' })).status).toBe(200);
    let received = '';
    const timeout = setTimeout(() => abort.abort(), 3000);
    try {
      while (!received.includes('"type":"cache_set"')) {
        const next = await reader.read();
        if (next.done) break;
        received += new TextDecoder().decode(next.value);
      }
    } finally { clearTimeout(timeout); }
    expect(received).toContain(`"runId":"${runId}"`);
    expect(received).toContain('"type":"cache_set"');
    const counters = await (await lab.request(1, `/runs/${runId}/metrics`)).json();
    expect(counters).toMatchObject({ db_queries: 1, lock_acquired: 1, rate_allowed: 1 });
    for (const suffix of ['summary:demo-shop', 'fence:demo-shop', 'bucket:demo-shop']) {
      expect(await lab.redis.pttl(`rc:{${runId}}:${suffix}`)).toBeGreaterThan(0);
    }
  } finally {
    abort.abort();
    await reader?.cancel().catch(() => {});
  }
});
