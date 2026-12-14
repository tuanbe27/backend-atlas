import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { assertSafe, traceChannel, type TraceEvent } from '../shared/trace';
import { snapshot } from '../shared/snapshot';
import { kafka, snapshotKafka } from '../shared/kafka';

export async function startRecorder(pool: Pool, broker:string, runId: string, fixtureId: string, file: string, name: string) {
  const dir = process.env.TRACE_EXPORT_DIR;
  if (!dir) return undefined;
  if (!/^rp-[a-z0-9-]+$/.test(fixtureId) || !/^src\/[a-z-]+\.integration\.test\.ts$/.test(file)) {
    throw new Error('Invalid fixture metadata');
  }
  // Isolate long-running snapshots from the harness's own admin operations.
  // Finish disconnecting this native client before the suite disposes Kafka.
  const admin = kafka(broker).admin();
  await admin.connect();
  const subscriber = await pool.connect();
  const mark = JSON.stringify({ barrier: randomUUID() });
  const steps: Array<{event:TraceEvent} & Awaited<ReturnType<typeof snapshot>> & {kafka: Awaited<ReturnType<typeof snapshotKafka>>}> = [];
  let pending = Promise.resolve();
  let failed: Error | undefined;
  let barrier: (() => void) | undefined;
  const onEvent = ({payload}: {payload?: string}) => {
    if (!payload) return;
    if (payload === mark) { barrier?.(); return; }
    const event = JSON.parse(payload) as TraceEvent;
    if (event.runId !== runId) return;
    pending = pending.then(async () => {
      if (failed || closed) return;
      steps.push({ event, ...await snapshot(pool, runId), kafka: await snapshotKafka(admin, runId) });
    }).catch((e:Error) => { failed = e; });
  };
  subscriber.on('notification', onEvent);
  await subscriber.query('LISTEN ' + traceChannel);
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    subscriber.off('notification', onEvent);
    // A failed assertion may abort a recording mid-read. Drain it before the
    // harness disconnects the native admin client.
    await pending;
    try { await subscriber.query('UNLISTEN ' + traceChannel); subscriber.release(); }
    catch { subscriber.release(true); }
    await admin.disconnect();
  }
  return {
    close,
    async finish(): Promise<string> {
      let timer: NodeJS.Timeout | undefined;
      try {
        const received = new Promise<void>((resolve, reject) => {
          barrier = resolve;
          timer = setTimeout(() => reject(new Error('Trace receipt barrier timed out')), 5000);
        });
        await Promise.all([received, pool.query('SELECT pg_notify($1,$2)', [traceChannel, mark])]);
        await pending;
        if (failed) throw failed;
        if (!steps.length) throw new Error('Could not record ' + fixtureId);
        const gitSha = execFileSync('git', ['rev-parse','HEAD'], { encoding:'utf8' }).trim();
        const { GITHUB_ACTIONS, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
        const ciRunUrl = GITHUB_ACTIONS === 'true' && GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID
          ? GITHUB_SERVER_URL + '/' + GITHUB_REPOSITORY + '/actions/runs/' + GITHUB_RUN_ID : null;
        const text = JSON.stringify({
          schemaVersion: 1, fixtureId, lab: 'reporting',
          test: { file: 'labs/reporting/' + file, name },
          gitSha, ciRunUrl, runId, recordedAt: new Date().toISOString(),
          snapshotTiming: 'read-after-event-received; serial snapshots, Kafka admin read after DB, both can lag event', steps,
        }, null, 2) + '\n';
        assertSafe(text);
        if (Buffer.byteLength(text)>2_000_000) throw new Error('Oversize fixture');
        await mkdir(dir, {recursive:true});
        const path = resolve(dir, fixtureId + '.json');
        await writeFile(path, text);
        return path;
      } finally {
        if (timer) clearTimeout(timer);
        await close();
      }
    },
  };
}
