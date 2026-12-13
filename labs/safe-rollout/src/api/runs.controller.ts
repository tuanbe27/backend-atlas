import { BadRequestException, Body, Controller, Get, Param, Post, Res, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { Client } from 'pg';
import { config, required } from '../shared/config';
import { encrypt } from '../shared/crypto';
import { pool, requireRun, tx } from '../shared/db';
import { seedFake } from '../shared/shopify';
import { traceChannel, type TraceEvent } from '../shared/trace';

let streams = 0;
@Controller()
export class RunsController {
  @Get('health')
  async health() {
    await pool.query('SELECT 1');
    return { status: 'ok' };
  }

  @Post('runs')
  async create(@Body() body: unknown) {
    if (body !== undefined && (!body || typeof body !== 'object' || Array.isArray(body))) {
      throw new BadRequestException('invalid body');
    }
    const requested = (body as { shopCount?: unknown } | undefined)?.shopCount;
    const shopCount = requested === undefined ? 20 : requested;
    if (typeof shopCount !== 'number' || !Number.isInteger(shopCount) || shopCount < 1 || shopCount > 1000) {
      throw new BadRequestException('shopCount must be an integer from 1 to 1000');
    }
    const runId = randomUUID();
    const expiresAt = new Date(Date.now() + config.runTtlMinutes * 60_000);
    const shops = Array.from({ length: shopCount }, (_, i) => ({
      shop: 'shop-' + String(i + 1).padStart(4, '0') + '.myshopify.com',
      legacyToken: 'sr_legacy_' + randomBytes(20).toString('hex'),
    }));
    await tx(async (client) => {
      await client.query('INSERT INTO runs (run_id,expires_at) VALUES ($1,$2)', [runId, expiresAt]);
      await client.query('INSERT INTO shops (run_id,shop) SELECT $1,unnest($2::text[])',
        [runId, shops.map(x => x.shop)]);
      await client.query(
        'INSERT INTO shop_tokens (run_id,shop,kind,status,legacy_token_enc) SELECT $1,s,$2,$3,t FROM unnest($4::text[],$5::bytea[]) AS d(s,t)',
        [runId, 'legacy', 'active', shops.map(x => x.shop), shops.map(x => encrypt(x.legacyToken))],
      );
      await client.query('INSERT INTO run_metrics (run_id) VALUES ($1)', [runId]);
      try { await seedFake(runId, expiresAt.getTime(), shops); }
      catch { throw new ServiceUnavailableException('fake Shopify unavailable'); }
    });
    return { runId, shops: shops.map(x => x.shop) };
  }

  @Get('runs/:runId/metrics')
  async metrics(@Param('runId') runId: string) {
    await requireRun(runId);
    const { rows: [row] } = await pool.query('SELECT * FROM run_metrics WHERE run_id=$1', [runId]);
    return row;
  }

  @Get('runs/:runId/events')
  async events(@Param('runId') runId: string, @Res() res: Response) {
    await requireRun(runId);
    if (streams >= 16) throw new ServiceUnavailableException('too many streams');
    streams++;
    const listener = new Client({ connectionString: required('DATABASE_URL'), connectionTimeoutMillis: 3000 });
    let closed = false;
    let heartbeat: NodeJS.Timeout | undefined;
    let expiration: NodeJS.Timeout | undefined;
    const close = () => {
      if (closed) return;
      closed = true;
      streams--;
      if (heartbeat) clearInterval(heartbeat);
      if (expiration) clearTimeout(expiration);
      void listener.end().catch(() => {});
      res.end();
    };
    res.once('close', close);
    listener.on('error', close);
    try {
      await listener.connect();
      await listener.query('LISTEN ' + traceChannel);
      if (closed) return;
      res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-store', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
      res.write(': ready\n\n');
      listener.on('notification', ({ payload }) => {
        if (!payload || closed) return;
        const event = JSON.parse(payload) as TraceEvent;
        if (event.runId === runId && !res.write('data: ' + payload + '\n\n')) close();
      });
      heartbeat = setInterval(() => { if (!res.write(': heartbeat\n\n')) close(); }, 15_000);
      expiration = setTimeout(close, config.runTtlMinutes * 60_000);
    } catch {
      if (res.headersSent || closed) close();
      else {
        closed = true;
        streams--;
        void listener.end().catch(() => {});
        throw new ServiceUnavailableException('trace unavailable');
      }
    }
  }
}
