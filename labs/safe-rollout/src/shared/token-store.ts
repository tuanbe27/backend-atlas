import type { PoolClient } from 'pg';
import pino from 'pino';
import { encrypt } from './crypto';
import { pool } from './db';
import { bump } from './metrics';
import { emit } from './trace';

const log = pino();
export interface TokenRow {
  kind: 'expiring' | 'legacy';
  status: 'active' | 'needs_reauth' | 'migration_pending' | 'migration_failed';
  token_version: number;
  access_expires_at: Date | null;
  access_token_enc: Buffer | null;
  refresh_token_enc: Buffer | null;
  legacy_token_enc: Buffer | null;
}

export async function readToken(runId: string, shop: string, client?: PoolClient): Promise<TokenRow | undefined> {
  const { rows } = await (client ?? pool).query<TokenRow>(
    `SELECT kind, status, token_version, access_expires_at, access_token_enc, refresh_token_enc, legacy_token_enc
     FROM shop_tokens WHERE run_id = $1 AND shop = $2${client ? ' FOR UPDATE' : ''}`,
    [runId, shop],
  );
  return rows[0];
}

export interface FreshPair {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  refreshExpiresAt: Date;
}

export async function saveRefreshedPair(
  client: PoolClient,
  runId: string,
  shop: string,
  version: number,
  pair: FreshPair,
  key?: Buffer,
): Promise<number> {
  const { rowCount } = await client.query(
    `UPDATE shop_tokens
     SET access_token_enc = $3, access_expires_at = $4,
         refresh_token_enc = $5, refresh_expires_at = $6,
         token_version = token_version + 1, updated_at = clock_timestamp()
     WHERE run_id = $1 AND shop = $2 AND token_version = $7`,
    [runId, shop, encrypt(pair.accessToken, key), pair.expiresAt,
      encrypt(pair.refreshToken, key), pair.refreshExpiresAt, version],
  );
  if (!rowCount) {
    await bump(runId, 'stale_write_skipped', 1, client);
    await emit(runId, 'stale_write_skipped', { shop, tokenVersion: version }, client);
    log.warn({ runId, shop, tokenVersion: version }, 'Skipped stale token write');
  }
  return rowCount ?? 0;
}
