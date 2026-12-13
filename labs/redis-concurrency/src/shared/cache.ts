import { GoneException, InternalServerErrorException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { LabContext } from './context';
import { releaseOwned } from './release';

type Summary = { shop: string; orderCount: number; totalCents: number };
type Result = Summary & { source: 'cache' | 'db' };

// A previous owner can publish and release between our miss and SET NX.
// Recheck and claim in one Redis operation, including on each retry.
const claimRebuild = `
  local cached = redis.call('GET', KEYS[1])
  if cached then return cached end
  if redis.call('SET', KEYS[2], ARGV[1], 'NX', 'PX', ARGV[2]) then return 1 end
  return 0
`;

function boundedTtl(expiresAt: number, ttlMs: number) {
  const remaining = Math.floor(expiresAt - performance.now());
  if (remaining <= 0) throw new GoneException('run expired');
  return Math.min(ttlMs, remaining);
}

async function aggregate(ctx: LabContext, runId: string, shop: string): Promise<Summary> {
  const { labMode, slowQueryMs } = ctx.config;
  await ctx.increment(runId, 'db_queries');
  const { rows } = await ctx.db.query(
    `SELECT count(*)::int AS count, coalesce(sum(total_cents), 0) AS cents
       ${labMode ? ', pg_sleep($3::double precision / 1000.0)' : ''}
       FROM shop_orders WHERE run_id = $1 AND shop = $2`,
    labMode ? [runId, shop, slowQueryMs] : [runId, shop],
  );
  const totalCents = Number(rows[0].cents);
  if (!Number.isSafeInteger(totalCents)) throw new InternalServerErrorException('unsafe summary total');
  const summary = { shop, orderCount: rows[0].count, totalCents };
  await ctx.emit(runId, 'db_query', summary);
  return summary;
}

export async function readSummary(
  ctx: LabContext, runId: string, shop: string, mode: 'naive' | 'lock', failMode?: string,
): Promise<Result | null> {
  const expiresAt = performance.now() + await ctx.run(runId, shop);
  const { cacheTtlMs, rebuildLockMs, rebuildWaitMs } = ctx.config;
  const key = ctx.key(runId, `summary:${shop}`);
  const lock = ctx.key(runId, `rebuild:summary:${shop}`);

  async function hit(raw: string): Promise<Result> {
    await ctx.increment(runId, 'cache_hit');
    await ctx.emit(runId, 'cache_hit', { shop, mode });
    return { ...JSON.parse(raw), source: 'cache' };
  }

  async function publish(summary: Summary): Promise<Result> {
    const jitterPercent = Math.ceil(Math.random() * 20);
    const ttlMs = boundedTtl(expiresAt, cacheTtlMs + Math.floor(cacheTtlMs * jitterPercent / 100));
    await ctx.redis.set(key, JSON.stringify(summary), 'PX', ttlMs);
    await ctx.increment(runId, 'cache_set');
    await ctx.emit(runId, 'cache_set', { ...summary, ttlMs });
    return { ...summary, source: 'db' };
  }

  const cached = await ctx.redis.get(key);
  if (cached !== null) return hit(cached);
  await ctx.increment(runId, 'cache_miss');
  await ctx.emit(runId, 'cache_miss', { shop, mode });
  if (mode === 'naive') return publish(await aggregate(ctx, runId, shop));

  const owner = randomUUID();
  const deadline = performance.now() + rebuildWaitMs;
  let waiting = false;
  do {
    const claim = await ctx.redis.eval(claimRebuild, 2, key, lock, owner, boundedTtl(expiresAt, rebuildLockMs));
    if (typeof claim === 'string') return hit(claim);
    if (claim === 1) {
      let crashed = false;
      try {
        await ctx.increment(runId, 'rebuild_lock_acquired');
        await ctx.emit(runId, 'rebuild_lock_acquired', { shop, owner });
        const summary = await aggregate(ctx, runId, shop);
        if (ctx.config.labMode && failMode === 'crash-rebuild') {
          crashed = true; // Simulate process death: leave the lease for Redis to expire.
          throw new InternalServerErrorException('crash-rebuild');
        }
        return await publish(summary);
      } finally {
        if (!crashed) await releaseOwned(ctx.redis, lock, owner);
      }
    }
    if (!waiting) {
      waiting = true;
      await ctx.increment(runId, 'rebuild_wait');
      await ctx.emit(runId, 'rebuild_wait', { shop });
    }
    await sleep(Math.min(25, Math.max(0, deadline - performance.now())));
  } while (performance.now() < deadline);

  await ctx.emit(runId, 'rebuild_timeout', { shop });
  return null;
}

export async function addOrder(ctx: LabContext, runId: string, shop: string, totalCents: number) {
  await ctx.run(runId, shop);
  // A standalone pg statement commits before the promise resolves. Never DEL before commit.
  const { rows } = await ctx.db.query(
    'INSERT INTO shop_orders (run_id, shop, total_cents) VALUES ($1, $2, $3) RETURNING id',
    [runId, shop, totalCents],
  );
  await ctx.redis.del(ctx.key(runId, `summary:${shop}`));
  await ctx.increment(runId, 'invalidated');
  const order = { id: rows[0].id, shop, totalCents };
  await ctx.emit(runId, 'cache_invalidated', order);
  return order;
}
