import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BadRequestException, Body, Controller, Get, HttpException, HttpStatus, Module, NotFoundException,
  Param, ParseUUIDPipe, Post, ServiceUnavailableException, Sse,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { LoggerModule, Logger } from 'nestjs-pino';
import { fromEvent, map } from 'rxjs';
import { config, labMode, log } from '../shared/config';
import { pool, tx } from '../shared/db';
import { arm } from '../shared/faults';
import { channels, connectRabbit, declareRun, dropRun, makePublisher, queueSnapshot, topology, Unroutable } from '../shared/rabbit';
import { bump, counters, emit, traceChannel, type TraceEvent } from '../shared/trace';

const events = new EventEmitter();
let rabbit: Awaited<ReturnType<typeof connectRabbit>>;
let publisher: ReturnType<typeof makePublisher>;
let brokerReady = false;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function requireBroker() {
  if (!brokerReady) throw new ServiceUnavailableException('RabbitMQ unavailable');
}

async function live(runId: string) {
  const { rowCount } = await pool.query('SELECT 1 FROM runs WHERE run_id=$1 AND ready AND expires_at>now()', [runId]);
  if (!rowCount) throw new NotFoundException('Run not found');
}

async function readState(runId: string) {
  const [rabbit, { rows: notifications }, { rows: metrics }] = await Promise.all([
    queueSnapshot(config.management, config.rabbitUser, config.rabbitPassword, runId),
    pool.query('SELECT * FROM notifications_sent WHERE run_id=$1 ORDER BY id', [runId]),
    pool.query('SELECT * FROM rabbit_metrics WHERE run_id=$1', [runId]),
  ]);
  return { rabbit, notifications_sent: notifications, metrics: metrics[0] };
}

@Controller()
class LabController {
  @Get('health') health() {
    requireBroker();
    return { status: 'ok' };
  }

  @Post('runs') async create() {
    requireBroker();
    const runId = randomUUID();
    await tx(async db => {
      await db.query('SELECT pg_advisory_xact_lock(526001)');
      const {rows} = await db.query('SELECT count(*)::integer AS count FROM runs');
      if (rows[0].count >= config.maxRuns) throw new HttpException('Run capacity reached',429);
      await db.query("INSERT INTO runs(run_id,expires_at) VALUES($1,now()+$2*interval '1 minute')",
        [runId,config.runTtlMinutes]);
      await db.query('INSERT INTO rabbit_metrics(run_id) VALUES($1)',[runId]);
    });

    let channel;
    try {
      channel = await rabbit.createChannel();
      channel.on('error', () => {});
      await declareRun(channel,runId);
      await pool.query('UPDATE runs SET ready=true WHERE run_id=$1',[runId]);
      return {runId};
    } catch {
      await pool.query('UPDATE runs SET expires_at=now() WHERE run_id=$1',[runId]);
      throw new ServiceUnavailableException('Could not provision queues');
    } finally {
      await channel?.close().catch(()=>{});
    }
  }

  @Post('runs/:id/notify') async notify(@Param('id',ParseUUIDPipe) id:string,
    @Body() input: { routingKey?:unknown; payload?:unknown; exchange?:unknown; messageId?:unknown }) {
    requireBroker();
    await live(id);
    if (!input || Array.isArray(input) ||
      Object.keys(input).some(k=>!['routingKey','payload','exchange','messageId'].includes(k))) {
      throw new BadRequestException('Invalid notification');
    }
    const { routingKey, payload, exchange = 'notify', messageId = randomUUID() } = input;
    if (typeof routingKey !== 'string' || !/^[a-z][a-z0-9.-]{0,95}$/.test(routingKey)
      || typeof exchange !== 'string' || !['notify','audit','ops'].includes(exchange)
      || typeof messageId !== 'string' || !uuid.test(messageId)
      || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new BadRequestException('Invalid notification');
    }
    if (exchange === 'notify' && !/^order\.[a-z0-9-]+\.[a-z0-9-]+$/.test(routingKey)) {
      throw new BadRequestException('Invalid topic routing key');
    }
    const content = Buffer.from(JSON.stringify(payload));
    if (content.length > 4096) throw new BadRequestException('Payload too large');
    const t = topology(id);
    const selected = exchange === 'audit' ? t.audit : exchange === 'ops' ? t.ops : t.notify;
    const fields = { messageId, routingKey, exchange:selected, instanceId:config.instanceId };
    await bump(id,'published');
    await emit(id,'published',fields);
    try {
      await publisher(selected,routingKey,messageId,content);
    } catch (error) {
      if (error instanceof Unroutable) {
        await bump(id,'unroutable');
        await emit(id,'returned_unroutable',fields);
        throw new HttpException('Notification was not routed',HttpStatus.UNPROCESSABLE_ENTITY);
      }
      throw new ServiceUnavailableException('Notification was not confirmed');
    }
    await bump(id,'confirmed');
    await emit(id,'confirmed',fields);
    return {messageId};
  }

  @Get('runs/:id/state') async state(@Param('id',ParseUUIDPipe) id:string) {
    await live(id);
    try { return await readState(id); }
    catch { throw new ServiceUnavailableException('State snapshot not yet available'); }
  }

  @Get('metrics') async metrics() {
    const columns = counters.map(k => 'coalesce(sum('+k+'),0)::integer AS '+k).join(',');
    const {rows} = await pool.query('SELECT '+columns+' FROM rabbit_metrics');
    return rows[0];
  }

  @Sse('runs/:id/trace') async trace(@Param('id',ParseUUIDPipe) id:string) {
    await live(id);
    return fromEvent<TraceEvent>(events,id).pipe(map(data=>({data})));
  }
}

@Controller('__lab/runs')
class FaultController {
  @Post(':id/faults') async fault(@Param('id',ParseUUIDPipe) id:string,
    @Body() body: { fault?:unknown; instanceId?:unknown }) {
    await live(id);
    if (!body || typeof body.fault !== 'string' || (body.instanceId !== undefined && typeof body.instanceId !== 'string')) {
      throw new BadRequestException('Invalid lab fault');
    }
    await arm(id,body.fault,body.instanceId);
    return { armed:true };
  }
}

@Module({
  imports:[LoggerModule.forRoot({ pinoHttp:{ autoLogging:false, quietReqLogger:true } })],
  controllers:[LabController,...labMode?[FaultController]:[]],
})
class AppModule {}

async function reap() {
  try {
    const {rows} = await pool.query<{run_id:string}>('SELECT run_id FROM runs WHERE expires_at<=now()');
    for (const {run_id} of rows) {
      const channel = await rabbit.createChannel();
      channel.on('error', () => {});
      try {
        await dropRun(channel,run_id);
        await pool.query('DELETE FROM runs WHERE run_id=$1 AND expires_at<=now()',[run_id]);
      } finally { await channel.close().catch(()=>{}); }
    }
  } catch {
    log.warn('RabbitMQ expired run cleanup will retry');
  } finally {
    setTimeout(reap, 1000).unref();
  }
}

async function main() {
  if (!labMode && process.env.LAB_BUG) log.warn('Lab fault ignored outside LAB_MODE');
  await pool.query(await readFile(join(process.cwd(),'migrations/001_init.sql'),'utf8'));
  rabbit = await connectRabbit(config.rabbit);
  if (labMode && process.env.LAB_BUG === 'without-confirm') {
    // Negative control: resolve on local write and miss the asynchronous return.
    const ch = await rabbit.createChannel();
    ch.on('error',()=>{brokerReady=false;});
    ch.once('close',()=>{brokerReady=false;});
    publisher=async(exchange,key,id,content)=>{
      ch.publish(exchange,key,content,{messageId:id,mandatory:true,deliveryMode:2});
    };
  } else {
    const ch = await rabbit.createConfirmChannel();
    ch.once('close',()=>{brokerReady=false;});
    publisher=makePublisher(ch,5000,!(labMode&&process.env.LAB_BUG==='without-mandatory'));
  }
  rabbit.once('close',()=>{brokerReady=false;});
  brokerReady=true;

  const listener=await pool.connect();
  listener.on('notification',note=>{
    if (!note.payload) return;
    try { const e:TraceEvent=JSON.parse(note.payload); events.emit(e.runId,e); }
    catch { log.warn('Lab trace event ignored'); }
  });
  await listener.query('LISTEN '+traceChannel);
  const app=await NestFactory.create(AppModule,{bufferLogs:true});
  app.useLogger(app.get(Logger));
  await app.listen(config.port,process.env.HOST ?? '0.0.0.0');
  process.send?.({port: app.getHttpServer().address().port});
  void reap();
}
main().catch(()=>{log.error('RabbitMQ lab API failed to start');process.exit(1);});
