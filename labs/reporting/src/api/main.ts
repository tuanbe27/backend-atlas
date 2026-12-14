import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import {
  Body, Controller, Get, HttpException, Module, NotFoundException, Param,
  ParseUUIDPipe, Post, Sse, BadRequestException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger, LoggerModule } from 'nestjs-pino';
import { fromEvent, map } from 'rxjs';
import { config, labMode, log } from '../shared/config';
import { pool, tx } from '../shared/db';
import { kafka, createTopics, topics, snapshotKafka } from '../shared/kafka';
import { traceChannel, type TraceEvent } from '../shared/trace';
import { snapshot } from '../shared/snapshot';
import { counters } from '../shared/metrics';
import { retention, setFault } from '../shared/faults';
import { ReportController } from './report';

const admin = kafka().admin();
const events = new EventEmitter();
async function live(id: string) {
  const {rowCount} = await pool.query('SELECT 1 FROM runs WHERE run_id=$1 AND ready AND expires_at>now()', [id]);
  if (!rowCount) throw new NotFoundException();
}

async function cleanup() {
  const { rows } = await pool.query('SELECT run_id FROM runs WHERE expires_at<=now()');
  for (const {run_id:id} of rows) {
    const t = topics(id);
    const { groups, errors } = await admin.listGroups();
    if (errors.length) throw new Error('Failed to inspect expired groups');
    for (const group of [t.group,t.backfill]) if (groups.some(g=>g.groupId===group)) await admin.deleteGroups([group]);
    const names = await admin.listTopics();
    const remaining = [t.orders].filter(name=>names.includes(name));
    if (remaining.length) await admin.deleteTopics({ topics:remaining });
    await pool.query('DELETE FROM runs WHERE run_id=$1 AND expires_at<=now()', [id]);
  }
}

@Controller()
class RunsController {
  @Get('health')
  health() { return {status:'ok'}; }

  @Post('runs')
  async create(@Body() body:Record<string,unknown>={}) {
    if (!body || Array.isArray(body) || Object.keys(body).some(k=>k!=='fault')
      || (body.fault!==undefined && (!labMode || typeof body.fault!=='string' || !body.fault))) throw new BadRequestException();
    const fault = labMode ? (body.fault as string|undefined) ?? (process.env.LAB_FAULT || process.env.LAB_BUG) : undefined;
    const ttl = fault?.startsWith('topic-retention-ms:') ? retention(fault) : undefined;
    const runId = randomUUID();
    // Reserve capacity in PostgreSQL before touching Kafka. Failed provisioning
    // immediately expires the reservation; cleanup can reap partial creations.
    await tx(async db => {
      await db.query('SELECT pg_advisory_xact_lock(621001)');
      const {rows:[{n}]} = await db.query('SELECT count(*)::int n FROM runs');
      if (n >= config.maxRuns) throw new HttpException('Run capacity reached',429);
      await db.query("INSERT INTO runs(run_id,expires_at) VALUES($1,now()+$2*interval '1 minute')",[runId,config.ttl]);
      await db.query('INSERT INTO run_metrics(run_id) VALUES($1)',[runId]);
    });
    try {
      await createTopics(admin,runId,ttl);
      if (fault && !ttl) await setFault(runId,fault);
      await pool.query('UPDATE runs SET ready=true WHERE run_id=$1',[runId]);
      return {runId};
    } catch (e) {
      await pool.query('UPDATE runs SET expires_at=now() WHERE run_id=$1',[runId]);
      throw e;
    }
  }

  @Get('runs/:id/state')
  async state(@Param('id',ParseUUIDPipe) id:string) {
    await live(id);
    const [{db,metrics}, info] = await Promise.all([snapshot(pool,id),snapshotKafka(admin,id)]);
    return { ...db, metrics, kafka:info, lag:info.group.committed.reduce((sum,p)=>sum+p.lag,0) };
  }

  @Sse('runs/:id/trace')
  async trace(@Param('id',ParseUUIDPipe) id:string) {
    await live(id);
    return fromEvent<TraceEvent>(events,id).pipe(map(data=>({data})));
  }

  @Get('metrics')
  async metrics() {
    const fields = counters.map(key=>'coalesce(sum('+key+'),0)::bigint AS '+key).join(',');
    const {rows:[totals]} = await pool.query('SELECT '+fields+' FROM run_metrics');
    return Object.fromEntries(Object.entries(totals).map(([key,n])=>[key, Number(n)]));
  }
}

@Controller('__lab/runs')
class FaultController {
  @Post(':id/faults')
  async arm(@Param('id', ParseUUIDPipe) id:string,@Body() body:Record<string,unknown>) {
    await live(id);
    if (!body || Object.keys(body).length!==1 || typeof body.fault!=='string') throw new BadRequestException();
    await setFault(id,body.fault);
    return {armed:true};
  }
}

@Module({
  imports: [LoggerModule.forRoot({pinoHttp:{autoLogging:false,quietReqLogger:true}})],
  controllers:[RunsController,ReportController,...(labMode ? [FaultController] : [])],
})
class AppModule {}

async function main() {
  await pool.query(await readFile(join(process.cwd(),'migrations/001_init.sql'),'utf8'));
  await admin.connect();
  const listener = await pool.connect();
  listener.on('notification', ({payload}) => {
    if (!payload) return;
    const event = JSON.parse(payload);
    if (event.runId) events.emit(event.runId,event);
  });
  await listener.query('LISTEN '+traceChannel);
  const app = await NestFactory.create(AppModule,{bufferLogs:true});
  app.useLogger(app.get(Logger));
  await app.listen(Number(process.env.PORT ?? 3006),process.env.HOST ?? '0.0.0.0');
  process.send?.({port:app.getHttpServer().address().port});
  const reap = async () => {
    try { await cleanup(); } catch { log.warn('Expired run cleanup pending; will retry'); }
    setTimeout(reap, process.env.NODE_ENV === 'test' ? 500 : 5000).unref();
  };
  void reap();
}
main().catch(()=>{ log.error('Lab API failed to start'); process.exit(1); });
