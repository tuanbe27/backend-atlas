import { Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { setTimeout as sleep } from 'node:timers/promises';

export async function waitUntil(probe: () => Promise<boolean>, timeout: number) {
  const end = performance.now() + timeout;
  do {
    if (await probe()) return true;
    if (performance.now() >= end) return false;
    await sleep(10);
  } while (performance.now() < end);
  return false;
}

@Injectable()
export class Router {
  fallbacks = 0;
  constructor(readonly primary: Pool, readonly replica: Pool) {}

  async write(id: string) {
    return this.primary.query('INSERT INTO entries VALUES ($1)', [id]);
  }

  async visible(pool: Pool, id: string) {
    return (await pool.query('SELECT 1 FROM entries WHERE id = $1', [id])).rowCount === 1;
  }

  async caughtUp(lsn: string, timeout: number) {
    return waitUntil(async () => {
      const { rows } = await this.replica.query('SELECT pg_last_wal_replay_lsn() >= $1::pg_lsn AS ready', [lsn]);
      return rows[0].ready;
    }, timeout);
  }

  async readAfter(id: string, lsn: string, timeout: number) {
    const ready = await this.caughtUp(lsn, timeout);
    if (!ready) this.fallbacks++;
    return { source: ready ? 'replica' : 'primary',
      found: await this.visible(ready ? this.replica : this.primary, id) };
  }
}
