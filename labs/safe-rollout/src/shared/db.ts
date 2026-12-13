import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { config, isRunId, isShop } from './config';

export const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: config.poolMax });
pool.on('error', () => process.stderr.write('Postgres idle connection closed unexpectedly\n'));
export type Executor = Pool | PoolClient;

export async function tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* an unusable connection is discarded below */ }
    throw error;
  } finally {
    client.release();
  }
}
export function validateShop(shop: unknown): string {
  if (!isShop(shop)) throw new BadRequestException('invalid shop');
  return shop;
}
export async function requireRun(runId: string) {
  if (!isRunId(runId)) throw new BadRequestException('invalid run ID');
  const found = await pool.query('SELECT 1 FROM runs WHERE run_id=$1 AND expires_at>now()', [runId]);
  if (!found.rowCount) throw new NotFoundException('run not found');
}
