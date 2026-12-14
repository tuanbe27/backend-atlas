import { Pool, type PoolClient } from 'pg';
import { config } from './config';

export const pool = new Pool({ connectionString: config.pg, max: 8 });
export async function tx<T>(body: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await body(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
export type Executor = Pick<PoolClient, 'query'>;
