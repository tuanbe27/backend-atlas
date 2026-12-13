import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { LabContext } from './context';

// Keep the counter for the lifetime of the run, not the much shorter lease.
// GET preserves the exact BIGINT as a decimal string across Lua and JavaScript.
const nextFence = `
  redis.call('INCR', KEYS[1])
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  return redis.call('GET', KEYS[1])
`;

export async function acquireSync(ctx: LabContext, runId: string, shop: string, ttlMs: number) {
  const owner = randomUUID();
  const fence = await ctx.redis.eval(nextFence, 1, ctx.key(runId, `fence:${shop}`), ttlMs) as string;
  const key = ctx.key(runId, `lock:sync:${shop}`);
  const value = `${owner}:${fence}`;
  // A losing request consumes a token but must never use it to update inventory.
  const acquired = await ctx.redis.set(key, value, 'PX', ctx.config.syncLockMs, 'NX');
  return { owner, fence, key, value, acquired: acquired === 'OK' };
}

export async function applySync(
  db: Pool, runId: string, shop: string, owner: string, fence: string, attemptId: string,
) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO shop_sync_state (run_id, shop) VALUES ($1, $2)
       ON CONFLICT (run_id, shop) DO NOTHING`,
      [runId, shop],
    );
    // The database enforces ordering even if Redis expired our lease mid-work.
    const result = await client.query(
      `UPDATE shop_sync_state
          SET inventory_version = inventory_version + 1, synced_by = $3,
              last_fence = $4, updated_at = now()
        WHERE run_id = $1 AND shop = $2 AND last_fence < $4`,
      [runId, shop, owner, fence],
    );
    const status = result.rowCount === 0 ? 'rejected_stale_fence' : 'applied';
    await client.query(
      'UPDATE sync_runs SET status = $2, finished_at = now() WHERE id = $1',
      [attemptId, status],
    );
    await client.query('COMMIT');
    return status;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
