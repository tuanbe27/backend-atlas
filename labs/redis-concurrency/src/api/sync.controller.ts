import { setTimeout as sleep } from 'node:timers/promises';
import {
  BadRequestException, ConflictException, Controller, Headers, HttpCode, Param, Post,
} from '@nestjs/common';
import { LabContext } from '../shared/context';
import { acquireSync, applySync } from '../shared/lock';
import { releaseOwned } from '../shared/release';

@Controller('runs/:runId/shops/:shop')
export class SyncController {
  constructor(private readonly ctx: LabContext) {}

  @Post('sync')
  @HttpCode(200)
  async sync(
    @Param('runId') runId: string,
    @Param('shop') shop: string,
    @Headers('x-lab-fail-mode') mode?: string,
  ) {
    const { ctx } = this;
    if (mode && (!ctx.config.labMode || mode !== 'pause-past-ttl')) {
      throw new BadRequestException('Unsupported or disabled lab fail mode');
    }

    const ttlMs = await ctx.run(runId, shop);
    const { owner, fence, key, value, acquired } = await acquireSync(ctx, runId, shop, ttlMs);
    const details = { shop, owner, fence };
    if (!acquired) {
      await ctx.db.query(
        `INSERT INTO sync_runs (run_id, shop, owner, fence, status, finished_at)
         VALUES ($1, $2, $3, $4, 'lock_busy', now())`,
        [runId, shop, owner, fence],
      );
      await ctx.increment(runId, 'lock_busy');
      await ctx.emit(runId, 'lock_busy', details);
      throw new ConflictException({ ...details, status: 'lock_busy' });
    }

    try {
      const attempt = await ctx.db.query<{ id: string }>(
        `INSERT INTO sync_runs (run_id, shop, owner, fence, status)
         VALUES ($1, $2, $3, $4, 'running') RETURNING id`,
        [runId, shop, owner, fence],
      );
      await ctx.increment(runId, 'lock_acquired');
      await ctx.emit(runId, 'lock_acquired', details);
      if (mode === 'pause-past-ttl') await sleep(ctx.config.syncLockMs * 2);
      await sleep(ctx.config.syncWorkMs);

      // This read is only for the trace. It cannot authorize a database write.
      if (await ctx.redis.get(key) !== value) {
        await ctx.emit(runId, 'lock_expired_during_work', details);
      }
      const status = await applySync(ctx.db, runId, shop, owner, fence, attempt.rows[0].id);
      if (status === 'rejected_stale_fence') {
        await ctx.increment(runId, 'fence_rejected');
        await ctx.emit(runId, 'fence_rejected', details);
        throw new ConflictException({ ...details, status });
      }
      await ctx.emit(runId, 'sync_applied', details);
      return { ...details, status };
    } finally {
      if (!await releaseOwned(ctx.redis, key, value)) {
        await ctx.increment(runId, 'release_not_owner');
        await ctx.emit(runId, 'release_not_owner', details);
      }
    }
  }
}
