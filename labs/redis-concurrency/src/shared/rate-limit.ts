import type { LabContext } from './context';

export async function takeAdminToken(ctx: LabContext, runId: string, shop: string) {
  const ttlMs = await ctx.run(runId, shop);
  const [allowed, retryAfterSeconds, tokens] = await ctx.redis.eval(
    ctx.lua('token-bucket.lua'),
    1,
    ctx.key(runId, `bucket:${shop}`),
    ctx.config.bucketCapacity,
    ctx.config.bucketRefillPerSec,
    ttlMs,
  ) as [number, number, string];

  const event = allowed ? 'rate_allowed' : 'rate_limited';
  await ctx.increment(runId, event);
  await ctx.emit(runId, event, { shop, tokens: Number(tokens), retryAfterSeconds });
  return { allowed: allowed === 1, retryAfterSeconds };
}
