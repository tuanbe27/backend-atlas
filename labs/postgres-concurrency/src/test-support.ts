import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { createLab, Database, sqlState } from './database';

class LocalPostgres extends PostgreSqlContainer {
  constructor() {
    super('postgres:16-alpine');
    this.withPassword(randomBytes(20).toString('hex'));
    this.withResourcesQuota({ cpu: 1.5, memory: 0.5 });
    this.hostConfig.PidsLimit = 150;
    this.hostConfig.LogConfig = { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } };
  }
}

export async function startLab() {
  const container = await new LocalPostgres().start();
  const url = container.getConnectionUri();
  const app = await createLab(url).catch(async e => { await container.stop(); throw e; });
  const db = app.get(Database);
  async function close() {
    try { await app.close(); } finally { await container.stop(); }
  }
  try {
    await db.pool.query(readFileSync('migrations/001_init.sql', 'utf8'));
    return { db, url, close };
  } catch (e) {
    await close();
    throw e;
  }
}

// No sleeps to arrange a race: all participants must actually arrive.
export function barrier(count: number) {
  let arrive!: () => void;
  const ready = new Promise<void>(resolve => { arrive = resolve; });
  return async () => {
    if (--count === 0) arrive();
    const watchdog = new AbortController();
    try {
      await Promise.race([ready, delay(8_000, null, { signal: watchdog.signal }).then(() => {
        throw new Error('Missing barrier participant');
      })]);
    } finally {
      watchdog.abort();
    }
  };
}

export async function outcome<T>(work: Promise<T>, expectedCode: string) {
  try {
    return await work;
  } catch (e) {
    if (sqlState(e) !== expectedCode) throw e;
    return expectedCode;
  }
}

export function record(name: string, value: unknown) {
  const dir = process.env.LAB10_OUTPUT ?? 'results';
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + '/' + name + '.json', JSON.stringify(value, null, 2) + '\n');
}

export async function observeIndexLock(db: Database, pid: number) {
  const deadline = Date.now() + 4_000;
  do {
    const result = await db.pool.query(
      "SELECT mode, granted FROM pg_locks WHERE pid = $1 AND relation = 'ledger'::regclass AND mode IN ('ShareLock', 'ShareUpdateExclusiveLock')",
      [pid],
    );
    if (result.rowCount) return result.rows[0] as { mode: string; granted: boolean };
    await delay(10);
  } while (Date.now() < deadline);
  throw new Error('Index builder never appeared in pg_locks');
}
