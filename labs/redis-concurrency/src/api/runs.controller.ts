import { Controller, Get, Param, Post, Res, ServiceUnavailableException } from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { LabContext } from '../shared/context';
import { traceChannel } from '../shared/trace';

@Controller()
export class RunsController {
  private streams = 0;

  constructor(private readonly ctx: LabContext) {}

  @Get('health')
  async health() {
    await Promise.all([this.ctx.db.query('SELECT 1'), this.ctx.redis.ping()]);
    return { status: 'ok' };
  }

  @Post('runs')
  async createRun() {
    const runId = randomUUID();
    const { rows: [run] } = await this.ctx.db.query<{ expires_at: Date }>(
      `WITH inserted AS (
         INSERT INTO runs (run_id, expires_at)
         VALUES ($1, clock_timestamp() + $2::int * interval '1 millisecond')
         RETURNING run_id, expires_at
       )
       INSERT INTO run_metrics (run_id) SELECT run_id FROM inserted
       RETURNING (SELECT expires_at FROM inserted) AS expires_at`,
      [runId, this.ctx.config.runTtlMs],
    );
    return { runId, expiresAt: run.expires_at };
  }

  @Get('runs/:runId/metrics')
  async metrics(@Param('runId') runId: string) {
    await this.ctx.run(runId);
    const { rows } = await this.ctx.db.query('SELECT * FROM run_metrics WHERE run_id = $1', [runId]);
    return rows[0];
  }

  @Get('runs/:runId/events')
  async events(@Param('runId') runId: string, @Res() res: Response) {
    const ttl = await this.ctx.run(runId);
    if (this.streams >= 20) throw new ServiceUnavailableException('Too many trace connections');
    this.streams++;
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    const sub = this.ctx.redis.duplicate({ lazyConnect: true });
    let heartbeat: NodeJS.Timeout | undefined;
    let expiration: NodeJS.Timeout | undefined;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      this.streams--;
      if (heartbeat) clearInterval(heartbeat);
      if (expiration) clearTimeout(expiration);
      sub.disconnect();
      res.end();
    };
    res.once('close', close);
    res.once('error', close);
    sub.on('error', close);
    sub.on('end', close);
    sub.on('message', (_channel, msg) => {
      if (!closed && !res.write(`data: ${msg}\n\n`)) close();
    });
    try {
      await sub.connect();
      await sub.subscribe(traceChannel(runId));
      if (closed) return;
      res.write(': ready\n\n');
      heartbeat = setInterval(() => { if (!res.write(': heartbeat\n\n')) close(); }, 15_000);
      expiration = setTimeout(close, ttl);
    } catch { close(); }
  }
}
