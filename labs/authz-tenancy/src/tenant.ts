import type { Pool, PoolClient } from 'pg';

export async function withinShop<T>(
  _db: Pool, _shop: string, _work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  throw new Error('No scoped transaction available');
}
