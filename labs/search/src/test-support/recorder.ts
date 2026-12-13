import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pool } from '../shared/core';
import { state } from '../shared/state';

type Trace = { runId: string; type: string; [k: string]: unknown };

// The event probe is used by assertions even without export. Only the five
// selected tests opt in to recording real snapshots and writing a fixture.
export async function observe(id: string) {
  const client = await pool.connect();
  const events: Trace[] = [];
  const steps: object[] = [];
  let fixture: string | undefined;
  let replay = false;
  let pending = Promise.resolve();
  let failure: Error | undefined;
  const barrier = randomUUID();
  let received: (() => void) | undefined;
  client.on('notification', ({ payload }) => {
    if (!payload) return;
    if (payload === barrier) { received?.(); return; }
    const event = JSON.parse(payload) as Trace;
    if (event.runId !== id) return;
    events.push(event);
    if (!fixture) return;
    const copying = replay ||= event.type === 'reindex_started';
    pending = pending.then(async () => {
      if (failure) return;
      const products = typeof event.productId === 'string' ? [event.productId] :
        (event.results as { productId?: string }[] | undefined)?.flatMap(r => r.productId ? [r.productId] : []);
      const snapshot = await state(id, products, copying);
      steps.push({ event, ...snapshot });
    }).catch(error => { failure = error; });
  });
  await client.query('LISTEN search_trace');
  async function flush() {
    let timer: NodeJS.Timeout | undefined;
    try {
      const done = new Promise<void>((resolve, reject) => {
        received = resolve;
        timer = setTimeout(() => reject(new Error('Missing trace barrier')), 10000);
      });
      await pool.query("SELECT pg_notify('search_trace',$1)", [barrier]);
      await done;
    } finally { clearTimeout(timer); }
  }
  return {
    events, flush,
    record(name: string) { if (process.env.TRACE_EXPORT_DIR) fixture = name; },
    async finish(name: string) {
      try {
        await flush();
        await pending;
        if (failure) throw failure;
        if (!fixture) return;
        const dir = process.env.TRACE_EXPORT_DIR!;
        const gitSha = process.env.GIT_SHA!;
        if (!/^[0-9a-f]{40}$/.test(gitSha) || !steps.length) throw new Error('Invalid fixture');
        const text = JSON.stringify({
          schemaVersion: 1, fixtureId: fixture, lab: 'search',
          test: { file: 'labs/search/src/search.integration.test.ts', name },
          gitSha, ciRunUrl: process.env.CI_RUN_URL || null, runId: id, recordedAt: new Date().toISOString(),
          snapshotTiming: 'Read after LISTEN/NOTIFY receipt; serial snapshots may be ahead of the event.',
          snapshotScope: {
            es: 'Active counts per index; prefer event product IDs, cap at 20 documents total.',
            kafka: 'Topic high watermarks and committed offsets of active group (replay group during copy).',
            db: 'Run metadata (without fault hooks) and DLT records; run_metrics shown in metrics.',
          },
          steps,
        }) + '\n';
        if (Buffer.byteLength(text) > 2_000_000 || /password|postgres(?:ql)?:\/\/|secret|api[_-]?key/i.test(text))
          throw new Error('Unsafe or oversized fixture: ' + Buffer.byteLength(text));
        await mkdir(dir, { recursive: true });
        await writeFile(resolve(dir, fixture + '.json'), text);
      } finally { client.release(true); }
    },
  };
}
