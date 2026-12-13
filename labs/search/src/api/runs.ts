import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { admin, emit, Envelope, es, limit, names, pool, producer } from '../shared/core';
import { aliases, createIndex, swap } from '../shared/catalog';
import { createTopics, offsets } from '../shared/stream';

// Exactly one API instance in this lab. Serialize each run's writes (not
// searches) and the FINAL replay fence only; the initial copy can run online.
const tails = new Map<string, Promise<void>>();
const copying = new Set<string>();
async function serial<T>(key: string, action: () => Promise<T>) {
  const before = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const done = new Promise<void>(resolve => { release = resolve; });
  tails.set(key, done);
  await before;
  try { return await action(); }
  finally {
    release();
    if (tails.get(key) === done) tails.delete(key);
  }
}

export async function requireRun(id: string) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id) ||
    !(await pool.query('SELECT 1 FROM runs WHERE run_id=$1 AND expires_at>now()', [id])).rowCount) {
    throw new NotFoundException();
  }
}

export function createRun() {
  return serial('create', async () => {
    const id = randomUUID();
    const created = await pool.query(`INSERT INTO runs(run_id, expires_at)
      SELECT $1, now()+make_interval(mins=>$2)
      WHERE (SELECT count(*) FROM runs)<$3
      AND NOT EXISTS (SELECT 1 FROM runs WHERE left(run_id::text,8)=$4)`,
    [id, limit('RUN_TTL_MINUTES',30), limit('MAX_RUNS',4), id.slice(0,8)]);
    if (!created.rowCount) throw new ConflictException('Run capacity exceeded');
    try {
      await createTopics(id);
      await createIndex(id);
      return { runId: id };
    } catch (e) {
      await pool.query('UPDATE runs SET expires_at=now() WHERE run_id=$1',[id]);
      throw e;
    }
  });
}

async function work(id: string, phase: 'v1' | 'v2' | 'replay') {
  for (let attempt = 0; attempt < 2; attempt++) {
    const child = spawn(process.execPath, ['dist/indexer/main.js', id, phase], {
      stdio: 'inherit', env: { ...process.env },
    });
    const result = await new Promise<{ code: number|null; signal: string|null }>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    if (result.code === 0) return;
    if (result.signal !== 'SIGKILL' || attempt) throw new Error('Indexer failed');
    await emit(id, 'indexer_restarted', { signal: result.signal, previousPid: child.pid });
  }
}

export function publish(id: string, events: Envelope[]) {
  return serial(id, async () => {
    await requireRun(id);
    const n = names(id);
    const allowed = await pool.query('UPDATE runs SET events=events+$1 WHERE run_id=$2 AND events+$1<=$3',
      [events.length, id, limit('MAX_EVENTS', 2000)]);
    if (!allowed.rowCount) throw new ConflictException('Event quota exceeded');
    const ack = await producer.send({ topic: n.topic, messages: events.map(e =>
      ({ key: e.productId, value: JSON.stringify(e) })) });
    if (!ack.length || ack.some(a => a.errorCode)) throw new Error('Missing broker acknowledgement');
    await work(id, (await aliases(id)).write === n.v1 ? 'v1' : 'v2');
    return { accepted: events.length };
  });
}

export async function reindex(id: string) {
  await requireRun(id);
  const n = names(id);
  if (copying.has(id)) throw new ConflictException('Copy in progress');
  copying.add(id);
  try {
    if ((await aliases(id)).read !== n.v1) throw new ConflictException('Already on v2');
    if (!await es.indices.exists({ index: n.v2 })) await createIndex(id, true);
    await emit(id, 'reindex_started', { group: n.replay });
    await work(id, 'replay');
    return await serial(id, async () => {
      // No new writes until the group and aliases agree. A new replay group
      // starts from offset 0. A retry resumes from its committed positions.
      if ((await offsets(n.topic, n.replay)).lag) await work(id, 'replay');
      const lag = (await offsets(n.topic, n.replay)).lag;
      if (lag !== 0) throw new Error('Replay still behind');
      await es.indices.refresh({ index: n.v2 });
      await emit(id, 'reindex_caught_up', { lag, group: n.replay });
      await swap(id);
      return aliases(id);
    });
  } finally { copying.delete(id); }
}

export async function sweep() {
  const rows = await pool.query('SELECT run_id FROM runs WHERE expires_at <= now()');
  for (const { run_id: id } of rows.rows) {
    if (copying.has(id) || tails.has(id)) continue;
    await serial(id, async () => {
      const n = names(id);
      const known = await admin.listGroups();
      if (known.errors.length) throw known.errors[0];
      const groups = known.groups.map(g => g.groupId).filter(g => g === n.group || g === n.replay);
      if (groups.length) await admin.deleteGroups(groups);
      const topics = (await admin.listTopics()).filter(t => t === n.topic || t === n.dlt);
      if (topics.length) await admin.deleteTopics({ topics });
      await es.indices.delete({ index: [n.v1, n.v2], ignore_unavailable: true });
      await pool.query('DELETE FROM runs WHERE run_id=$1', [id]);
    });
  }
}
