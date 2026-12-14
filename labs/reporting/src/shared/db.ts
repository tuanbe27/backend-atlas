import { Pool, type PoolClient } from 'pg';
export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export type Executor = Pool | PoolClient;
export async function tx<T>(work: (client: PoolClient) => Promise<T>, session?:PoolClient) {
  const client = session ?? await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally { if (!session) client.release(); }
}
export async function activeRuns() {
  const result = await pool.query<{run_id:string}>(
    'SELECT run_id FROM runs WHERE ready AND expires_at>now() ORDER BY run_id');
  const only = process.env.NODE_ENV === 'test' ? process.env.TEST_RUN_ID : undefined;
  return result.rows.map(row => row.run_id).filter(id => !only || id === only);
}
