import { setTimeout as sleep } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { config } from './config';
import { decrypt } from './crypto';
import { tx } from './db';
import { bump } from './metrics';
import { requestRefresh, ShopifyError } from './shopify';
import { readToken, saveRefreshedPair, type TokenRow } from './token-store';
import { emit } from './trace';

type Result =
  | { status: 200; accessToken: string; expiresAt: Date | null; kind: TokenRow['kind'] }
  | { status: 404 | 409 | 503 };

function available(row: TokenRow | undefined): Result | undefined {
  if (!row) return { status: 404 };
  if (row.status === 'needs_reauth') return { status: 409 };
  // An exchanged legacy credential is no longer valid, even if verification has not completed.
  if (row.status !== 'active') return { status: 503 };
  if (row.kind === 'legacy') {
    return { status: 200, kind: row.kind, accessToken: decrypt(row.legacy_token_enc!), expiresAt: null };
  }
  if (row.access_expires_at && row.access_expires_at.getTime() > Date.now() + config.refreshSkewMs) {
    return { status: 200, kind: row.kind, accessToken: decrypt(row.access_token_enc!), expiresAt: row.access_expires_at };
  }
  return undefined;
}

async function refresh(
  client: PoolClient, runId: string, shop: string, row: TokenRow, failMode?: string,
): Promise<Result> {
  const tokenVersion = row.token_version;
  const refreshToken = decrypt(row.refresh_token_enc!);
  await emit(runId, 'refresh_started', { shop, tokenVersion }, client);
  const backoffs = [100, 300];
  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    try {
      const response = await requestRefresh(runId, shop, refreshToken, failMode);
      const expiresAt = new Date(started + response.expires_in * 1000);
      const saved = await saveRefreshedPair(client, runId, shop, tokenVersion, {
        accessToken: response.access_token, refreshToken: response.refresh_token, expiresAt,
        refreshExpiresAt: new Date(started + response.refresh_token_expires_in * 1000),
      });
      await bump(runId, 'refresh_calls', attempt, client);
      if (!saved) return { status: 503 };
      await emit(runId, 'refresh_succeeded', { shop, tokenVersion: tokenVersion + 1 }, client);
      return { status: 200, kind: 'expiring', accessToken: response.access_token, expiresAt };
    } catch (error) {
      if (!(error instanceof ShopifyError)) throw error;
      const { status, code } = error;
      const retryable = status === 0 || status === 429 || status >= 500;
      if (retryable && attempt <= backoffs.length) {
        const delayMs = backoffs[attempt - 1];
        await emit(runId, 'refresh_retry', { shop, attempt, status, delayMs }, client);
        await sleep(delayMs);
        continue;
      }
      await bump(runId, 'refresh_calls', attempt, client);
      await emit(runId, 'refresh_failed', { shop, attempt, status, retryable }, client);
      if (status === 401 && code === 'invalid_request') {
        await client.query(
          `UPDATE shop_tokens SET status = 'needs_reauth', updated_at = clock_timestamp()
           WHERE run_id = $1 AND shop = $2`, [runId, shop],
        );
        await bump(runId, 'reauth_required', 1, client);
        await emit(runId, 'reauth_required', { shop }, client);
        return { status: 409 };
      }
      if (retryable) await bump(runId, 'refresh_failed_retryable', 1, client);
      return { status: 503 };
    }
  }
}

export async function provideToken(runId: string, shop: string, failMode?: string): Promise<Result> {
  const fast = available(await readToken(runId, shop));
  if (fast) return fast;
  try {
    return await tx(async (client) => {
      await client.query("SELECT set_config('lock_timeout', $1, true)", [`${config.refreshLockTimeoutMs}ms`]);
      const row = await readToken(runId, shop, client);
      const current = available(row);
      if (current) {
        if (current.status === 200) {
          await bump(runId, 'refresh_waited', 1, client);
          await emit(runId, 'refresh_waited', { shop, tokenVersion: row!.token_version }, client);
        }
        return current;
      }
      return refresh(client, runId, shop, row!, failMode);
    });
  } catch (error) {
    if ((error as { code?: string }).code === '55P03') return { status: 503 };
    throw error;
  }
}
