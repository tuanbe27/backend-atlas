import { Pool } from 'pg';
import { PostgresTrace } from './test-trace';
import { Database, sqlState } from './database';
import { barrier, observeIndexLock, outcome, record, startLab } from './test-support';

// The red run changes the mechanisms, never expectations. See scripts/check-red.cjs.
import { before } from './profile';
let lab: Awaited<ReturnType<typeof startLab>>;
let db: Database;
let trace: PostgresTrace | undefined;
beforeAll(async () => {
  lab = await startLab();
  db = lab.db;
  if (process.env.TRACE_EXPORT_DIR && !before) trace = new PostgresTrace(process.env.TRACE_EXPORT_DIR, db.pool);
  const version = await db.pool.query('SHOW server_version');
  record('environment', { version: version.rows[0].server_version, before, sha: process.env.LAB10_SHA });
});
afterAll(async () => {
  try { await trace?.finish(); } finally { await lab?.close(); }
});

type Strategy = 'blind' | 'atomic' | 'locked' | 'serializable';
async function depositTwice(strategy: Strategy) {
  await db.pool.query('UPDATE accounts SET balance = 100 WHERE id = 1');
  const together = barrier(2);
  const reads: number[] = [];
  const transactions = await Promise.all([1, 2].map(() =>
    db.transaction(async (client, attempt) => {
      // A lock holder must NOT wait for a reader that it is blocking.
      if (strategy === 'locked' || strategy === 'atomic') await together();
      if (strategy === 'atomic') {
        await client.query('UPDATE accounts SET balance = balance + $1 WHERE id = 1', [10]);
        return;
      }
      const query = strategy === 'locked'
        ? 'SELECT balance FROM accounts WHERE id = 1 FOR UPDATE'
        : 'SELECT balance FROM accounts WHERE id = 1';
      const previous: number = (await client.query(query)).rows[0].balance;
      reads.push(previous);
      if (trace && strategy !== 'serializable') {
        await trace.sample('pg-lost-update', 'balance_read', { strategy, previous });
      }
      if (strategy !== 'locked' && attempt === 0) await together();
      await client.query('UPDATE accounts SET balance = $1 WHERE id = 1', [previous + 10]);
    }, strategy === 'serializable' ? 'SERIALIZABLE' : 'READ COMMITTED', 2),
  ));
  const balance: number = (await db.pool.query('SELECT balance FROM accounts WHERE id = 1')).rows[0].balance;
  const result = { balance, reads, retries: transactions.reduce((n, tx) => n + tx.retries, 0) };
  if (trace && strategy !== 'serializable') {
    await trace.sample('pg-lost-update', 'deposit_result', { strategy, ...result });
  }
  return result;
}

it('T1: reproduces lost update from two stale READ COMMITTED reads', async () => {
  const lost = await depositTwice('blind');
  const corrected = await depositTwice(before ? 'blind' : 'atomic');
  record('T1', { lost, corrected });
  expect(lost).toEqual({ reads: [100, 100], balance: 110, retries: 0 });
  expect(corrected.balance).toBe(120);
});

it('T2: retains both deposits with atomic SQL, a row lock, or retry on 40001', async () => {
  const atomic = await depositTwice(before ? 'blind' : 'atomic');
  const locked = await depositTwice(before ? 'blind' : 'locked');
  const serializable = await depositTwice(before ? 'blind' : 'serializable');
  record('T2', { atomic, locked, serializable });
  expect([atomic.balance, locked.balance, serializable.balance]).toEqual([120, 120, 120]);
  expect(locked.reads).toEqual([100, 110]);
  expect(serializable.retries).toBe(1);
  expect(serializable.reads).toEqual([100, 100, 110]);
});

async function goOffCall(isolation: 'REPEATABLE READ' | 'SERIALIZABLE') {
  await db.pool.query('UPDATE doctors SET on_call = true');
  const together = barrier(2);
  const count = 'SELECT count(*)::int AS n FROM doctors WHERE on_call';
  const results = await Promise.all([1, 2].map(id =>
    outcome(db.transaction(async client => {
      const n = (await client.query(count)).rows[0].n;
      if (trace) await trace.sample('pg-write-skew', 'on_call_read', { isolation, n, id });
      await together();
      if (n > 1) await client.query('UPDATE doctors SET on_call = false WHERE id = $1', [id]);
    }, isolation), '40001'),
  ));
  const result = {
    remaining: (await db.pool.query(count)).rows[0].n,
    errors: results.filter(value => value === '40001'),
  };
  if (trace) await trace.sample('pg-write-skew', 'on_call_result', { isolation, ...result });
  return result;
}

it('T3: detects write skew under snapshot isolation and prevents it under SERIALIZABLE', async () => {
  const skew = await goOffCall('REPEATABLE READ');
  const safe = await goOffCall(before ? 'REPEATABLE READ' : 'SERIALIZABLE');
  record('T3', { skew, safe });
  expect(skew).toEqual({ remaining: 0, errors: [] });
  expect(safe).toEqual({ remaining: 1, errors: ['40001'] });
});

it('T4: four workers drain unlocked jobs while another transaction holds job 1', async () => {
  const together = barrier(4);
  const claim = before
    ? 'SELECT id FROM jobs WHERE NOT done ORDER BY id LIMIT 1 FOR UPDATE'
    : 'SELECT id FROM jobs WHERE NOT done ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED';
  const take = (worker: number, first = false) => db.transaction(async client => {
    await client.query("SET LOCAL lock_timeout = '2s'");
    const job = (await client.query(claim)).rows[0];
    if (!job) return false;
    if (trace) await trace.sample('pg-skip-locked', 'job_claimed', { worker, jobId: job.id });
    if (first) await together();
    await client.query('UPDATE jobs SET done = true WHERE id = $1', [job.id]);
    await client.query('INSERT INTO receipts (job_id, worker) VALUES ($1, $2)', [job.id, worker]);
    return true;
  });
  const whileHeld = await db.transaction(async holder => {
    const held = await holder.query('SELECT id FROM jobs WHERE id = 1 FOR UPDATE');
    if (trace) await trace.sample('pg-skip-locked', 'job_held', { jobId: held.rows[0].id });
    const workers = await Promise.all([1, 2, 3, 4].map(worker => outcome((async () => {
      let n = 0;
      while ((await take(worker, n === 0)).value) n++;
      return n;
    })(), '55P03')));
    const pending = (await holder.query('SELECT id FROM jobs WHERE NOT done ORDER BY id')).rows;
    if (trace) await trace.sample('pg-skip-locked', 'workers_finished', { workers, pending });
    return { workers, pending };
  });
  await take(1); // the formerly locked job is now available
  const final = (await db.pool.query(
    'SELECT count(*)::int AS total, count(DISTINCT job_id)::int AS jobs, count(DISTINCT worker)::int AS workers FROM receipts',
  )).rows[0];
  const unfinished = (await db.pool.query('SELECT id FROM jobs WHERE NOT done')).rows;
  record('T4', { ...whileHeld.value, final, unfinished });
  if (trace) await trace.sample('pg-skip-locked', 'jobs_complete', final);
  expect(whileHeld.value.workers).not.toContain('55P03');
  expect(whileHeld.value.pending).toEqual([{ id: 1 }]);
  expect(final).toEqual({ total: 12, jobs: 12, workers: 4 });
  expect(unfinished).toEqual([]);
});

async function lockPair(ordered: boolean) {
  await db.pool.query('UPDATE accounts SET balance = 100');
  const together = barrier(2);
  if (trace && !ordered) trace.watchWait();
  const results = await Promise.all([[1, 2], [2, 1]].map(ids => outcome(db.transaction(async client => {
    if (ordered) {
      ids.sort((a, b) => a - b);
      await together();
    }
    for (const [position, id] of ids.entries()) {
      await client.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [id]);
      if (trace) await trace.sample('pg-deadlock', 'row_locked', { ordered, id, position });
      if (!ordered && position === 0) await together();
    }
    await client.query('UPDATE accounts SET balance = balance + 1');
  }), '40P01')));
  if (trace && !ordered) await trace.stopWatching();
  const result = {
    errors: results.filter(result => result === '40P01'),
    balances: (await db.pool.query('SELECT balance FROM accounts ORDER BY id')).rows.map(row => row.balance),
  };
  if (trace) await trace.sample('pg-deadlock', 'lock_result', { ordered, ...result });
  return result;
}

it('T5: detects deadlock 40P01, then acquires both row locks in the same order', async () => {
  const timeout = (await db.pool.query('SHOW deadlock_timeout')).rows[0].deadlock_timeout;
  const reversed = await lockPair(false);
  const ordered = await lockPair(!before);
  record('T5', { deadlock_timeout: timeout, reversed, ordered });
  expect(reversed).toEqual({ errors: ['40P01'], balances: [101, 101] });
  expect(ordered).toEqual({ errors: [], balances: [102, 102] });
});

it('T6: the unique key guards both ON CONFLICT and explicit 23505 handling', async () => {
  if (before) await db.pool.query('ALTER TABLE inbox DROP CONSTRAINT inbox_event_id_key');
  const deliver = async (sql: string) => {
    await db.pool.query('TRUNCATE inbox');
    const together = barrier(8);
    const inserts = await Promise.all(Array.from({ length: 8 }, () => db.session(async client => {
      await together();
      try {
        return (await client.query(sql)).rowCount;
      } catch (e) {
        if (sqlState(e) !== '23505') throw e;
        return '23505';
      }
    })));
    return {
      stored: (await db.pool.query('SELECT * FROM inbox')).rowCount,
      duplicates: inserts.filter(result => result === '23505').length,
      ignored: inserts.filter(result => result === 0).length,
    };
  };
  const ignore = await deliver('INSERT INTO inbox (event_id) VALUES (42) ON CONFLICT DO NOTHING');
  const catchError = await deliver('INSERT INTO inbox (event_id) VALUES (42)');
  record('T6', { ignore, catchError });
  expect(ignore).toEqual({ stored: 1, ignored: 7, duplicates: 0 });
  expect(catchError).toEqual({ stored: 1, ignored: 0, duplicates: 7 });
});

type Plan = {
  'Node Type': string;
  'Index Name'?: string;
  'Actual Rows': number;
  Plans?: Plan[];
};

function flatten(node: Plan): Plan[] {
  return [node, ...(node.Plans ?? []).flatMap(flatten)];
}

it('T7: verifies plan shapes before and after composite, reversed and partial indexes', async () => {
  await db.pool.query(
    'INSERT INTO orders SELECT i, i % 1000, i, (i / 1000) % 5 = 0 FROM generate_series(1, 200000) AS i',
  );
  await db.pool.query('ANALYZE orders');
  const explain = async (name: string, pendingOnly = false) => {
    const sql = pendingOnly
      ? 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id FROM orders WHERE tenant_id = 42 AND created_at >= 100001 AND pending'
      : 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id FROM orders WHERE tenant_id = 42 AND created_at >= 100001';
    const raw = (await db.pool.query(sql)).rows[0]['QUERY PLAN'];
    record('T7-' + name, raw);
    const root: Plan = raw[0].Plan;
    const nodes = flatten(root);
    return {
      rows: root['Actual Rows'],
      nodes: nodes.map(node => node['Node Type']),
      indexes: nodes.map(node => node['Index Name']).filter(Boolean),
    };
  };
  const unindexed = await explain('unindexed');
  await db.pool.query('CREATE INDEX orders_reverse ON orders (created_at, tenant_id)');
  const reversed = await explain('reverse');
  await db.pool.query('DROP INDEX orders_reverse');
  if (!before) await db.pool.query('CREATE INDEX orders_lookup ON orders (tenant_id, created_at)');
  const composite = await explain('composite');
  const filtered = await explain('filtered', true);
  if (!before) await db.pool.query('DROP INDEX orders_lookup');
  await db.pool.query('CREATE INDEX orders_pending ON orders (tenant_id, created_at) WHERE pending');
  const partial = await explain('partial', true);
  record('T7', { unindexed, reversed, composite, filtered, partial });
  expect(unindexed.nodes).toContain('Seq Scan');
  expect(reversed.nodes.some(type => ['Seq Scan', 'Index Scan', 'Bitmap Index Scan'].includes(type))).toBe(true);
  expect([unindexed.rows, reversed.rows, composite.rows, filtered.rows, partial.rows]).toEqual([100, 100, 100, 20, 20]);
  expect(composite.indexes).toContain('orders_lookup');
  expect(filtered.indexes).toContain('orders_lookup');
  expect(partial.indexes).toContain('orders_pending');
  for (const sample of [composite, filtered, partial]) {
    expect(sample.nodes.some(type => type === 'Index Scan' || type === 'Bitmap Index Scan')).toBe(true);
  }
});

it('T8: bounds a slow statement and returns the only pool slot in finally', async () => {
  const pool = new Pool({ connectionString: lab.url, max: 1, connectionTimeoutMillis: 800 });
  async function nextRequest() {
    try {
      return (await pool.query('SELECT 1 AS ok')).rows[0].ok;
    } catch (e) {
      // This is a client-side pool error, not a PostgreSQL SQLSTATE.
      if (!(e instanceof Error) || !/timeout exceeded when trying to connect/i.test(e.message)) throw e;
      return e.message;
    }
  }
  let leaked: import('pg').PoolClient | undefined;
  try {
    const held = await pool.connect();
    let exhausted;
    try {
      exhausted = await nextRequest();
    } finally {
      held.release();
    }
    const handle = async () => {
      const client = await pool.connect();
      try {
        await client.query("SET statement_timeout = '200ms'");
        return await outcome(client.query('SELECT pg_sleep(5)'), '57014');
      } finally {
        if (before) leaked = client;
        else client.release();
      }
    };
    const cancelled = await handle();
    const available = await nextRequest();
    record('T8', { exhausted, cancelled, available });
    expect(exhausted).toMatch(/timeout exceeded/i);
    expect(cancelled).toBe('57014');
    expect(available).toBe(1);
  } finally {
    // The red case models a leaked checkout. Close its client after collecting evidence.
    leaked?.release(true);
    await pool.end();
  }
});

async function buildIndex(concurrent: boolean) {
  return db.session(async builder => {
    const pid = (await builder.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await builder.query("SET lock_timeout = '5s'");
    let build: Promise<unknown> | undefined;
    try {
      const observation = await db.transaction(async holder => {
        // Keep the builder in flight: regular DDL queues for ShareLock;
        // CONCURRENTLY acquires ShareUpdateExclusiveLock, then waits for this old writer.
        await holder.query('INSERT INTO ledger VALUES (10)');
        const ddl = concurrent
          ? 'CREATE INDEX CONCURRENTLY ledger_amount_idx ON ledger (amount)'
          : 'CREATE INDEX ledger_amount_idx ON ledger (amount)';
        build = builder.query(ddl);
        // Attach a rejection handler immediately; the awaited original still propagates failures.
        void build.catch(() => {});
        const lock = await observeIndexLock(db, pid);
        const writer = await outcome(db.transaction(async client => {
          await client.query("SET LOCAL lock_timeout = '800ms'");
          await client.query('INSERT INTO ledger VALUES (20)');
        }), '55P03');
        return { lock, insert: writer === '55P03' ? writer : 'committed' };
      });
      await build;
      const { rows: [index] } = await db.pool.query(
        "SELECT indisvalid FROM pg_index WHERE indexrelid = 'ledger_amount_idx'::regclass",
      );
      const values = (await db.pool.query('SELECT amount FROM ledger ORDER BY amount')).rows.map(r => r.amount);
      return { ...observation.value, valid: index.indisvalid, values };
    } finally {
      await build?.catch(() => {});
      await builder.query('RESET lock_timeout');
    }
  });
}

it('T9: a queued normal index blocks INSERT, CONCURRENTLY lets it commit', async () => {
  const ordinary = await buildIndex(false);
  await db.pool.query('DROP INDEX ledger_amount_idx; TRUNCATE ledger');
  const online = await buildIndex(!before);
  record('T9', { ordinary, online });
  expect(ordinary).toEqual({
    lock: { mode: 'ShareLock', granted: false }, insert: '55P03', valid: true, values: [10],
  });
  expect(online).toEqual({
    lock: { mode: 'ShareUpdateExclusiveLock', granted: true }, insert: 'committed', valid: true, values: [10, 20],
  });
});
