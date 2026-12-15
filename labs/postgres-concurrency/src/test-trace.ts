import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from 'pg';

type Id = 'pg-lost-update' | 'pg-write-skew' | 'pg-skip-locked' | 'pg-deadlock';
type Lock = { pid: number; xid: string | null; granted: boolean; blockedBy: number[] };
type Step = { event: Record<string, unknown>; db: Record<string, unknown[]>; pg: { locks: Lock[] } };
type Source = { file: string; name: string };
type Trace = { runId: string; tests: Source[]; steps: Step[] };

const queries = {
  accounts: 'SELECT id, balance FROM accounts ORDER BY id LIMIT 20',
  doctors: 'SELECT id, on_call FROM doctors ORDER BY id LIMIT 20',
  jobs: 'SELECT id, done FROM jobs ORDER BY id LIMIT 20',
  receipts: 'SELECT job_id, worker FROM receipts ORDER BY job_id LIMIT 20',
};

const tables: Record<Id, (keyof typeof queries)[]> = {
  'pg-lost-update': ['accounts'],
  'pg-write-skew': ['doctors'],
  'pg-skip-locked': ['jobs', 'receipts'],
  'pg-deadlock': ['accounts'],
};

// The observer is a different pooled backend from the transactions holding
// locks. Do not export SQL, users, client addresses or activity text.
async function locks(pool: Pool) {
  return (await pool.query<Lock>(`
    SELECT a.pid, a.backend_xid::text AS xid, l.locktype, l.mode, l.granted,
           l.relation::regclass::text AS relation, l.transactionid::text AS transactionid,
           pg_blocking_pids(a.pid) AS "blockedBy"
      FROM pg_stat_activity a JOIN pg_locks l USING (pid)
     WHERE a.datname = current_database() AND a.pid <> pg_backend_pid()
       AND a.backend_type = 'client backend' AND a.xact_start IS NOT NULL
       AND (l.locktype = 'transactionid' OR l.relation IN
         ('accounts'::regclass, 'doctors'::regclass, 'jobs'::regclass, 'receipts'::regclass))
     ORDER BY a.pid, l.locktype, l.mode, l.granted
  `)).rows;
}

export class PostgresTrace {
  private readonly traces = new Map<Id, Trace>();
  private watcher?: Promise<void>;
  private watchError?: unknown;
  private active = false;

  constructor(private readonly dir: string, private readonly pool: Pool) {}

  async sample(id: Id, type: string, data: Record<string, unknown>, observed?: Lock[]) {
    const name = expect.getState().currentTestName;
    if (!name) throw new Error('No active Jest test');
    const trace: Trace = this.traces.get(id) ?? { runId: randomUUID(), tests: [], steps: [] };
    this.traces.set(id, trace);
    if (!trace.tests.some(test => test.name === name)) {
      trace.tests.push({ file: 'labs/postgres-concurrency/src/postgres.integration.test.ts', name });
    }
    const step: Step = {
      event: { type, ts: new Date().toISOString(), runId: trace.runId, testId: name.split(':')[0], ...data },
      db: {}, pg: { locks: [] },
    };
    trace.steps.push(step);
    step.pg.locks = observed ?? await locks(this.pool);
    for (const table of tables[id]) step.db[table] = (await this.pool.query(queries[table])).rows;
  }

  // Poll the independent observer while the existing T5 barrier is in use.
  // No timer arranges the conflict. A missed wait is never synthesized.
  watchWait() {
    this.active = true;
    this.watcher = (async () => {
      while (this.active) {
        const rows = await locks(this.pool);
        if (rows.some(row => !row.granted && row.blockedBy.length)) {
          await this.sample('pg-deadlock', 'lock_wait', { ordered: false }, rows);
          return;
        }
        await delay(15);
      }
    })().catch(error => { this.watchError = error; });
  }

  async stopWatching() {
    this.active = false;
    await this.watcher;
    if (this.watchError) throw this.watchError;
  }

  async finish() {
    await this.stopWatching();
    const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const ciRunUrl = process.env.GITHUB_RUN_ID
      ? 'https://github.com/tuanbe27/backend-atlas/actions/runs/' + process.env.GITHUB_RUN_ID : null;
    mkdirSync(this.dir, { recursive: true });
    for (const [fixtureId, { runId, tests, steps }] of this.traces) {
      const document = {
        schemaVersion: 1, lab: 'postgres-concurrency', fixtureId, gitSha, ciRunUrl, runId,
        test: tests[0], tests, snapshotTiming: 'read-after-event-received; independent PG samples, not an atomic snapshot',
        recordedAt: new Date().toISOString(), steps,
      };
      const bytes = JSON.stringify(document, null, 2) + '\n';
      if (Buffer.byteLength(bytes) >= 210_000) throw new Error(fixtureId + ' exceeds size limit');
      writeFileSync(join(this.dir, fixtureId + '.json'), bytes);
    }
  }
}
