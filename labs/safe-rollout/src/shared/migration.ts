import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { config } from './config';
import { decrypt, encrypt } from './crypto';
import { pool, tx } from './db';
import { bucketFor, invalidateFlag, readFlag, writeFlag } from './flags';
import { bump } from './metrics';
import { exchange, ShopifyError, verifyAccess as verify } from './shopify';
import type { TokenRow } from './token-store';
import { emit } from './trace';

const FLAG = 'expiring_tokens';
const events = {
  exchanged: 'migration_exchanged', verified: 'migration_verified',
  verify_failed: 'migration_verify_failed', replayed: 'migration_replayed',
  failed: 'migration_failed', skipped_not_in_rollout: 'migration_skipped', halted: 'migration_halted',
} as const;
type Outcome = keyof typeof events;
type Batch = { migrated: number; failed: number; skipped: number; verifyFailed: number; halted: boolean };

async function record(client: PoolClient, runId: string, shop: string, outcome: Outcome, detail = '') {
  await client.query(
    'INSERT INTO migration_attempts (run_id, shop, outcome, detail) VALUES ($1, $2, $3, $4)',
    [runId, shop, outcome, detail],
  );
  await emit(runId, events[outcome], { shop, detail }, client);
}

// Reserve pool capacity for the short transactions that publish each step.
// The advisory lock serializes run/retry across API processes, not flag updates.
let batches = 0;
async function exclusive(runId: string, work: () => Promise<Batch>) {
  if (batches >= Math.floor(config.poolMax / 2)) throw new ServiceUnavailableException('busy');
  batches++;
  try {
    return await tx(async client => {
      const result = await client.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', [runId]);
      if (!result.rows[0].acquired) throw new ConflictException('migration in progress');
      return work();
    });
  } finally {
    batches--;
  }
}

async function savePair(runId: string, shop: string, row: TokenRow, replay: boolean) {
  if (!row.legacy_token_enc) return;
  const started = Date.now();
  const pair = await exchange(runId, shop, decrypt(row.legacy_token_enc));
  if (replay && (
    (row.access_token_enc && decrypt(row.access_token_enc) !== pair.access_token) ||
    (row.refresh_token_enc && decrypt(row.refresh_token_enc) !== pair.refresh_token)
  )) return;

  const access = encrypt(pair.access_token);
  const refresh = encrypt(pair.refresh_token);
  // A replay recovers the same credentials; it must not extend their lifetimes.
  await tx(async client => {
    const result = await client.query(
      `UPDATE shop_tokens SET access_token_enc=$3, refresh_token_enc=$4,
         access_expires_at=LEAST(access_expires_at, $5), refresh_expires_at=LEAST(refresh_expires_at, $6),
         token_version=token_version+1, updated_at=clock_timestamp()
       WHERE run_id=$1 AND shop=$2 AND token_version=$7 AND status='migration_pending'`,
      [runId, shop, access, refresh,
        new Date(started + pair.expires_in * 1000), new Date(started + pair.refresh_token_expires_in * 1000),
        row.token_version],
    );
    if (!result.rowCount) throw new ConflictException('token version changed');
    if (replay) await bump(runId, 'replayed', 1, client);
    await record(client, runId, shop, replay ? 'replayed' : 'exchanged');
  });
  row.token_version++;
  row.access_token_enc = access;
  row.refresh_token_enc = refresh;
  return pair.access_token;
}


async function migrateShop(runId: string, shop: string, retry: boolean, batch: Batch) {
  // Make the old credential unavailable to the provider before the remote
  // exchange revokes it. An interrupted claim can be resumed by retry-failed.
  const { rows: [row] } = await pool.query<TokenRow>(
    `UPDATE shop_tokens SET status='migration_pending', updated_at=clock_timestamp()
     WHERE run_id=$1 AND shop=$2 AND kind='legacy' AND status=ANY($3::text[])
     RETURNING legacy_token_enc, access_token_enc, refresh_token_enc, token_version`,
    [runId, shop, retry ? ['migration_failed', 'migration_pending'] : ['active']],
  );
  if (!row) throw new ConflictException('shop changed');

  let verified = false;
  let failure = 'verification failed';
  try {
    const token = retry ? row.access_token_enc && decrypt(row.access_token_enc)
      : await savePair(runId, shop, row, false);
    verified = !!token && await verify(runId, shop, token);
    if (!verified) {
      batch.verifyFailed++;
      await tx(async client => {
        await bump(runId, 'verify_failed', 1, client);
        await record(client, runId, shop, 'verify_failed');
      });
      const replay = await savePair(runId, shop, row, true);
      verified = !!replay && await verify(runId, shop, replay);
    }
  } catch (error) {
    if (!(error instanceof ShopifyError)) throw error;
    failure = 'exchange failed';
  }

  await tx(async client => {
    const result = await client.query(
      `UPDATE shop_tokens SET status=$3, kind=$4, updated_at=clock_timestamp(),
         legacy_delete_after=CASE WHEN $4='expiring' THEN clock_timestamp() + $5 * interval '1 millisecond' END
       WHERE run_id=$1 AND shop=$2 AND status='migration_pending' AND token_version=$6`,
      [runId, shop, verified ? 'active' : 'migration_failed', verified ? 'expiring' : 'legacy',
        config.legacyRetainMs, row.token_version],
    );
    if (!result.rowCount) throw new ConflictException('token version changed');
    await bump(runId, verified ? 'migrated' : 'migration_failed', 1, client);
    await record(client, runId, shop, verified ? 'verified' : 'failed', verified ? '' : failure);
  });
  if (verified) batch.migrated++;
  else batch.failed++;
}

export function migrateBatch(runId: string, batchSize: number) {
  return exclusive(runId, async () => {
    const batch: Batch = { migrated: 0, failed: 0, skipped: 0, verifyFailed: 0, halted: false };
    // Limit exchanges, not the scan: otherwise an out-of-cohort prefix could starve every later batch.
    const candidates = await pool.query<{ shop: string }>(
      "SELECT shop FROM shop_tokens WHERE run_id=$1 AND kind='legacy' AND status='active' ORDER BY shop", [runId],
    );
    for (const { shop } of candidates.rows) {
      const flag = await readFlag(runId, FLAG);
      if (flag.killed || flag.percent === 0) {
        await tx(async client => {
          await bump(runId, 'halted', 1, client);
          await record(client, runId, shop, 'halted', 'flag off');
        });
        batch.halted = true;
        break;
      }
      if (bucketFor(FLAG, shop) >= flag.percent * 100) {
        await tx(client => record(client, runId, shop, 'skipped_not_in_rollout'));
        batch.skipped++;
        continue;
      }
      await migrateShop(runId, shop, false, batch);
      const attempted = batch.migrated + batch.failed;
      if (batch.verifyFailed >= config.rollbackMinFailures &&
          batch.verifyFailed / attempted >= config.rollbackFailRatio) {
        const reason = `verification failed for ${batch.verifyFailed}/${attempted} shops`;
        await tx(async client => {
          await writeFlag(runId, FLAG, { percent: 0, killed: true, actor: 'auto-rollback', reason }, client);
          await bump(runId, 'auto_rollbacks', 1, client);
          await emit(runId, 'rollback_triggered', { shop, attempted, verifyFailed: batch.verifyFailed }, client);
        });
        invalidateFlag(runId, FLAG);
        batch.halted = true;
        break;
      }
      if (attempted >= batchSize) break;
    }
    return batch;
  });
}

export function retryFailed(runId: string) {
  return exclusive(runId, async () => {
    const batch: Batch = { migrated: 0, failed: 0, skipped: 0, verifyFailed: 0, halted: false };
    const { rows } = await pool.query<{ shop: string }>(
      `SELECT shop FROM shop_tokens WHERE run_id=$1 AND kind='legacy'
       AND status IN ('migration_failed','migration_pending') ORDER BY shop`, [runId],
    );
    for (const { shop } of rows) await migrateShop(runId, shop, true, batch);
    return batch;
  });
}

export async function purgeLegacy(runId: string) {
  const { rowCount } = await pool.query(
    `UPDATE shop_tokens SET legacy_token_enc=NULL, updated_at=clock_timestamp()
     WHERE run_id=$1 AND kind='expiring' AND status='active'
       AND legacy_token_enc IS NOT NULL AND legacy_delete_after <= clock_timestamp()`,
    [runId],
  );
  return { purged: rowCount };
}
