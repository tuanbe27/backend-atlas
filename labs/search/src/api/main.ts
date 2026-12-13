import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import {
  Controller, Body, Get, Post, Query, Param, Sse, Module, BadRequestException, NotFoundException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger, LoggerModule } from 'nestjs-pino';
import { Observable } from 'rxjs';
import { admin, Change, enabled, es, metrics, parse, pool, producer } from '../shared/core';
import { search } from '../shared/catalog';
import { state } from '../shared/state';
import { createRun, requireRun, publish, reindex, sweep } from './runs';

@Controller()
class Api {
  @Get('health') async health() {
    await Promise.all([pool.query('SELECT 1'), es.ping(), admin.listTopics()]);
    return { ok: true };
  }
  @Get('metrics') stats() { return metrics(); }
  @Post('runs') run() { return createRun(); }
  @Post('runs/:id/products') add(@Param('id') id: string, @Body() body: Change[]) {
    return publish(id, parse(body));
  }
  @Get('runs/:id/search') async find(@Param('id') id: string, @Query() query: Record<string, string>) {
    await requireRun(id);
    const { q, shop, tag } = query;
    if (!q || Object.entries(query).some(([k,v]) =>
      !['q','shop','tag'].includes(k) || typeof v !== 'string' || !v.length || v.length > 128) ||
      (shop && !/^[a-z0-9-]+\.myshopify\.com$/.test(shop))) throw new BadRequestException();
    return search(id, q, shop, tag);
  }
  @Post('runs/:id/reindex') copy(@Param('id') id: string) { return reindex(id); }
  @Get('runs/:id/state') async inspect(@Param('id') id: string) {
    await requireRun(id);
    return state(id);
  }
  @Sse('runs/:id/trace') async trace(@Param('id') id: string) {
    await requireRun(id);
    return new Observable<{ data: object }>(subscriber => {
      const cx = pool.connect();
      void cx.then(async client => {
        client.on('notification', ({ payload }) => {
          if (!payload) return;
          const event = JSON.parse(payload);
          if (event.runId === id) subscriber.next({ data: event });
        });
        await client.query('LISTEN search_trace');
      }).catch(e => subscriber.error(e));
      return () => { void cx.then(client => client.release(true)).catch(() => {}); };
    });
  }
  @Post('__lab/runs/:id/faults') async fault(@Param('id') id: string, @Body() body: { fault: string }) {
    if (!enabled()) throw new NotFoundException();
    await requireRun(id);
    if (!body || Object.keys(body).length !== 1 || typeof body.fault !== 'string' ||
      !/^(indexer-crash-after-bulk|poison:[a-zA-Z0-9_-]{1,64}|bulk-item-fail:[a-zA-Z0-9_-]{1,64}:[1-9][0-9]?)$/.test(body.fault))
      throw new BadRequestException();
    await pool.query('UPDATE runs SET fault=$2 WHERE run_id=$1', [id, body.fault]);
    return { armed: true };
  }
}

@Module({
  imports: [LoggerModule.forRoot({ pinoHttp: { autoLogging: false, level: process.env.NODE_ENV === 'test' ? 'error' : 'info' } })],
  controllers: [Api],
})
class App {}

export async function boot(port = 3007) {
  await Promise.all([admin.connect(), producer.connect(), pool.query(readFileSync('migrations/001_init.sql', 'utf8'))]);
  const app = await NestFactory.create<NestExpressApplication>(App, { bufferLogs: true, bodyParser: false });
  app.useBodyParser('json', { limit: '2mb' });
  app.useLogger(app.get(Logger));
  await app.listen(port, '0.0.0.0');
  return app;
}

if (require.main === module) void boot().then(app => {
  setInterval(() => sweep().catch(e => app.get(Logger).error(e.message)), 15000).unref();
});
