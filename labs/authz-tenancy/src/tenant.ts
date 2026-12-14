import type { Pool, PoolClient } from 'pg';

export async function withinShop<T>(
  db: Pool, shop: string, work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!shop) throw new Error('Tenant is required');
  const client = await db.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    // Parameterized equivalent of SET LOCAL; never use a session-scoped setting.
    await client.query("SELECT set_config('app.shop_id', $1, true)", [shop]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}
