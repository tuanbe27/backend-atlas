import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

export interface CreateRunOptions {
  maxActiveRuns?: number;
}

export interface CreateOrderOptions {
  maxOrdersPerRun?: number;
}

export class LimitReachedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LimitReachedError';
  }
}

export const UPSERT_ORDER_SQL = `INSERT INTO orders (run_id, order_id, status, attempts, updated_at)
  VALUES ($1, $2, 'queued', 0, now())
  ON CONFLICT (run_id, order_id)
  DO UPDATE SET status = 'queued', attempts = 0, last_error = NULL, updated_at = now()`;

export async function createRunInDb(
  pool: Pool,
  runTtlHours: number,
  options: CreateRunOptions = {},
): Promise<{ runId: string }> {
  const runId = randomUUID();
  const expiresAt = new Date(Date.now() + runTtlHours * 3_600_000);

  if (options.maxActiveRuns === undefined) {
    await pool.query('INSERT INTO runs (id, expires_at) VALUES ($1, $2)', [runId, expiresAt]);
    return { runId };
  }

  // Serialize the count + insert so concurrent callers cannot both win a slot.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('active_runs'))");
    const { rows } = await client.query(
      'SELECT COUNT(*)::int AS n FROM runs WHERE expires_at > now()',
    );
    if (rows[0].n >= options.maxActiveRuns) {
      await client.query('ROLLBACK');
      throw new LimitReachedError('Too many active runs');
    }
    await client.query('INSERT INTO runs (id, expires_at) VALUES ($1, $2)', [runId, expiresAt]);
    await client.query('COMMIT');
    return { runId };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function upsertOrderInDb(
  pool: Pool,
  runId: string,
  orderId: string,
  options: CreateOrderOptions = {},
): Promise<void> {
  if (options.maxOrdersPerRun !== undefined) {
    // Lock the run row so the count and insert are atomic per run.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const run = await client.query('SELECT id FROM runs WHERE id = $1 FOR UPDATE', [runId]);
      if (run.rowCount === 0) {
        await client.query('ROLLBACK');
        throw new Error('run not found');
      }
      const { rows } = await client.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE order_id = $2)::int AS same
         FROM orders
         WHERE run_id = $1`,
        [runId, orderId],
      );
      const total = rows[0].total;
      const same = rows[0].same;
      // Re-enqueueing an existing order does not consume a new slot.
      if (same === 0 && total >= options.maxOrdersPerRun) {
        await client.query('ROLLBACK');
        throw new LimitReachedError('Too many orders in run');
      }
      await client.query(UPSERT_ORDER_SQL, [runId, orderId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
    return;
  }

  await pool.query(UPSERT_ORDER_SQL, [runId, orderId]);
}

export async function getRunFromDb(pool: Pool, runId: string) {
  const { rows } = await pool.query(
    `SELECT o.order_id, o.status, o.attempts, o.last_error, o.updated_at,
            COUNT(e.id)::int AS effect_count
     FROM orders o
     LEFT JOIN order_effects e
       ON e.run_id = o.run_id AND e.order_id = o.order_id
     WHERE o.run_id = $1
     GROUP BY o.run_id, o.order_id, o.status, o.attempts, o.last_error, o.updated_at
     ORDER BY o.order_id`,
    [runId],
  );

  return {
    runId,
    orders: rows.map((row) => ({
      orderId: row.order_id,
      status: row.status,
      attempts: row.attempts,
      lastError: row.last_error,
      updatedAt: row.updated_at,
      effectCount: row.effect_count,
    })),
  };
}

export async function recordOrderEffectTx(
  pool: Pool,
  params: {
    runId: string;
    orderId: string;
    jobId: string;
    attempt: number;
    throwAfterInsert?: boolean;
  },
): Promise<{ inserted: boolean }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const insertResult = await client.query(
      `INSERT INTO order_effects (run_id, order_id, job_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (run_id, order_id) DO NOTHING
       RETURNING id`,
      [params.runId, params.orderId, params.jobId],
    );
    const inserted = (insertResult.rowCount ?? 0) > 0;

    if (params.throwAfterInsert) {
      throw new Error('simulated failure after insert (test)');
    }

    await client.query(
      `UPDATE orders
       SET status = 'done',
           attempts = CASE WHEN status = 'done' THEN attempts ELSE $3 END,
           last_error = NULL,
           updated_at = now()
       WHERE run_id = $1 AND order_id = $2`,
      [params.runId, params.orderId, params.attempt],
    );

    await client.query('COMMIT');
    return { inserted };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
