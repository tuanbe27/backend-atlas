import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { assertSafe, traceChannel, type TraceEvent } from '../shared/trace';
import { snapshot } from '../shared/snapshot';
import { kafka, snapshotKafka, topics } from '../shared/kafka';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import { log } from '../shared/config';
import { compactSnapshot, snapshotScope } from './trace-scope';

export async function startRecorder(pool: Pool, broker:string, runId: string, fixtureId: string, file: string, name: string) {
  const dir = process.env.TRACE_EXPORT_DIR;
  if (!dir) return undefined;
  if (!/^ko-[a-z0-9-]+$/.test(fixtureId) || !/^src\/[a-z-]+\.integration\.test\.ts$/.test(file)) {
    throw new Error('Invalid fixture metadata');
  }
  // Isolate long-running snapshots from the harness's own admin operations.
  // Finish disconnecting this native client before the suite disposes Kafka.
  const admin = kafka(broker).admin();
  await admin.connect();
  const steps: Array<Awaited<ReturnType<typeof snapshot>> & {
    event:TraceEvent;
    kafka:Awaited<ReturnType<typeof snapshotKafka>>;
    kafkaReadAttempts:number;
  }> = [];
  // listGroups starts every readKafka attempt. Observe this recorder's own
  // client, without another broker request or a change to the shared API.
  const compact = fixtureId === 'ko-compaction';
  const groupId = topics(runId).group;
  const listGroups = admin.listGroups.bind(admin);
  let kafkaReadAttempts = 0;
  admin.listGroups = async (...args) => {
    kafkaReadAttempts++;
    const result = await listGroups(...args);
    const group = result.groups.find(g => g.groupId === groupId);
    const states = KafkaJS.ConsumerGroupStates;
    if (!result.errors.length && group && group.state !== states.STABLE && group.state !== states.EMPTY) {
      const state = Object.keys(states).find(k => states[k as keyof typeof states] === group.state);
      log.warn({ runId, fixtureId, stepIndex:steps.length, attempt:kafkaReadAttempts,
        operation:'listGroups', state:state ?? group.state }, 'Group assignment in transition');
    }
    return result;
  };
  const subscriber = await pool.connect();
  const mark = JSON.stringify({ barrier: randomUUID() });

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
      const data = await snapshot(pool, runId);
      kafkaReadAttempts = 0;
      const info = await snapshotKafka(admin, runId);
      steps.push({ event, ...(compact ? compactSnapshot(data, event) : data), kafka:info, kafkaReadAttempts });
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
          schemaVersion: 1, fixtureId, lab: 'kafka-outbox',
          test: { file: 'labs/kafka-outbox/' + file, name },
          gitSha, ciRunUrl, runId, recordedAt: new Date().toISOString(),
          ...(compact ? { snapshotScope } : {}),
          snapshotTiming: 'read-after-event-received; serial snapshots, Kafka admin read after DB, both can lag event', steps,
        }, null, compact ? 0 : 2) + '\n';
        assertSafe(text);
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
