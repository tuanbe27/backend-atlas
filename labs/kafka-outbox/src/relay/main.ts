import type { PoolClient } from 'pg';
import { config, delay, log } from '../shared/config';
import { activeRuns, pool, tx } from '../shared/db';
import { headers, type OrderEvent } from '../shared/events';
import { takeFault } from '../shared/faults';
import { producer, send, topics, type Producer } from '../shared/kafka';
import { inc } from '../shared/metrics';
import { emit } from '../shared/trace';
import { publishState } from './order-state';

interface Pending { id: string; run_id: string; payload: OrderEvent }
const { instanceId } = config;
let stopping = false;
process.once('SIGTERM', () => { stopping = true; });
process.once('SIGINT', () => { stopping = true; });

async function announce(session: PoolClient, runId: string) {
  await tx(async client => {
    const { rows: [run] } = await client.query<{ last_relay: string | null }>(
      'SELECT last_relay FROM runs WHERE run_id=$1 AND ready AND expires_at>now() FOR UPDATE', [runId]);
    if (!run) return;
    const previous = run.last_relay;
    // SIGKILL cannot emit anything. Only the new lock holder can confirm loss.
    if (previous !== null) {
      await emit(runId, 'relay_lock_lost', { instanceId: previous, observedBy: instanceId }, client);
      if (previous !== instanceId) await inc(runId, 'relay_failovers', client);
    }
    await client.query('UPDATE runs SET last_relay=$2 WHERE run_id=$1', [runId, instanceId]);
    await emit(runId, 'relay_lock_acquired', { previous }, client);
  }, session);
}

async function publish(session: PoolClient, p: Producer, { id, run_id: runId, payload: event }: Pending) {
  const { orderId, eventId, version } = event;
  const { orders, state } = topics(runId);
  let ack: Awaited<ReturnType<typeof send>>;
  let topic = orders;
  try {
    ack = await send(p, runId, orders, orderId, JSON.stringify(event), headers(runId, event));
    topic = state;
    await publishState(p, runId, event);
  } catch {
    // Record the failing stage, never raw broker errors (possible credentials).
    const error = topic === orders ? 'orders publish failed' : 'order-state publish failed';
    await tx(async client => {
      const { rows: [row] } = await client.query(
        'UPDATE outbox SET attempts=attempts+1,last_error=$2 WHERE id=$1 RETURNING attempts', [id, error]);
      if (!row) return; // run expired during send
      await inc(runId, 'outbox_publish_failed', client);
      await emit(runId, 'outbox_publish_failed',
        { orderId, eventId, version, topic, attempt: row.attempts, error }, client);
    }, session);
    return false;
  }
  // Both records are durable, but a crash here still causes a replay.
  if (await takeFault(runId, 'relay-crash-after-send') !== undefined) process.exit(1);
  await tx(async client => {
    const marked = await client.query('UPDATE outbox SET published_at=clock_timestamp(),last_error=NULL WHERE id=$1', [id]);
    if (!marked.rowCount) return;
    await inc(runId, 'outbox_published', client);
    await emit(runId, 'outbox_published', { orderId, eventId, version, topic: orders, ...ack }, client);
  }, session);
  return true;
}

async function relay(session: PoolClient, p: Producer) {
  let known = new Set<string>();
  let nextCleanup = 0;
  while (!stopping) {
    const runs = await activeRuns();
    for (const id of runs) if (!known.has(id)) await announce(session, id);
    known = new Set(runs);
    if (Date.now() >= nextCleanup) {
      await session.query(
        `DELETE FROM outbox WHERE run_id=ANY($1::uuid[])
         AND published_at < now()-$2::bigint * interval '1 millisecond'`, [runs, config.retention]);
      nextCleanup = Date.now() + Math.min(config.retention, 60000);
    }
    const { rows } = await session.query<Pending>(
      `SELECT id,run_id,payload FROM outbox WHERE run_id=ANY($1::uuid[])
       AND published_at IS NULL ORDER BY id LIMIT $2`, [runs, config.batch]);
    const blocked = new Set<string>();
    for (const row of rows) {
      if (stopping) break;
      // A failed version must be retried before the next version of that
      // aggregate. Other orders in the batch may still make progress.
      const key = row.run_id + ':' + row.payload.orderId;
      if (blocked.has(key)) continue;
      if (!await publish(session, p, row)) blocked.add(key);
    }
    if (!rows.length || blocked.size) await delay(config.standby);
  }
}

async function main() {
  // Session lock: never return this connection to the pool while publishing.
  const session = await pool.connect();
  session.on('error', () => {
    log.error('Relay lock session lost');
    process.exit(1);
  });
  try {
    while (!stopping) {
      const { rows: [lock] } = await session.query('SELECT pg_try_advisory_lock(21001) AS acquired');
      if (lock.acquired) {
        const p = await producer();
        try { await relay(session, p); } finally { await p.disconnect(); }
        return;
      }
      await delay(config.standby);
    }
  } finally {
    session.release(true);
    await pool.end();
  }
}

void main().catch(() => {
  log.error('Relay stopped unexpectedly');
  process.exit(1);
});
