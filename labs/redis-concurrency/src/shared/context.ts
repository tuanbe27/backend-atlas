import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Config } from './config';
import { counters, type Counter } from './metrics';
import { lua } from './lua';
import { traceChannel, type TraceEventType } from './trace';

export class LabContext {
  readonly db: Pool;
  readonly redis: Redis;
  readonly lua = lua;
  private cleanup?: NodeJS.Timeout;

  constructor(readonly config: Config) {
    this.db = new Pool({ connectionString: config.databaseUrl, max: 32, connectionTimeoutMillis: 5000 });
    this.redis = new Redis(config.redisUrl, { enableOfflineQueue: false, lazyConnect: true, maxRetriesPerRequest: 1 });
  }

  async start(): Promise<void> {
    const sql = await readFile(resolve(__dirname, '../../migrations/001_init.sql'), 'utf8');
    const conn = await this.db.connect();
    try {
      await conn.query('BEGIN');
      // Serialize fresh migrations when both API processes start together.
      await conn.query('SELECT pg_advisory_xact_lock(190001)');
      await conn.query(sql);
      await conn.query('COMMIT');
    } catch (err) {
      await conn.query('ROLLBACK');
      throw err;
    } finally {
      conn.release();
    }
    await this.redis.connect();
    this.cleanup = setInterval(() => {
      void this.db.query('DELETE FROM runs WHERE expires_at <= clock_timestamp()')
        .catch((err: unknown) => process.stderr.write(`Redis lab run cleanup failed: ${err instanceof Error ? err.name : 'unknown'}\n`));
    }, 60_000);
    this.cleanup.unref();
  }

  key(runId: string, suffix: string): string {
    return `rc:{${runId}}:${suffix}`;
  }

  async run(runId: string, shop?: string): Promise<number> {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(runId)) {
      throw new BadRequestException('Invalid run ID');
    }
    if (shop !== undefined && !/^[a-z0-9][a-z0-9-]{0,62}(?:\.myshopify\.com)?$/.test(shop)) {
      throw new BadRequestException('Invalid shop');
    }
    const { rows } = await this.db.query<{ ttl: number }>(
      'SELECT floor(extract(epoch FROM (expires_at - clock_timestamp())) * 1000)::int AS ttl FROM runs WHERE run_id = $1',
      [runId],
    );
    const ttl = rows[0]?.ttl ?? 0;
    if (ttl < 1) throw new NotFoundException('Run not found or expired');
    return ttl;
  }

  async increment(runId: string, counter: Counter): Promise<void> {
    if (!counters.includes(counter)) throw new Error('Unknown counter');
    await this.db.query(`UPDATE run_metrics SET ${counter} = ${counter} + 1 WHERE run_id = $1`, [runId]);
  }

  async emit(runId: string, type: TraceEventType, details: Record<string, unknown> = {}): Promise<void> {
    await this.redis.publish(traceChannel(runId), JSON.stringify({ ...details, ts: new Date().toISOString(), runId, type }));
  }

  async close(): Promise<void> {
    if (this.cleanup) clearInterval(this.cleanup);
    if (this.redis.status === 'ready') {
      try { await this.redis.quit(); } finally { this.redis.disconnect(); }
    } else this.redis.disconnect();
    await this.db.end();
  }
}
