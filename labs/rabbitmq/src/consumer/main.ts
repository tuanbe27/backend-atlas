import type { Channel, ConsumeMessage } from 'amqplib';
import { setTimeout as delay } from 'node:timers/promises';
import { config, log, labMode } from '../shared/config';
import { pool, tx } from '../shared/db';
import { bump, emit } from '../shared/trace';
import { readFault, takeFault } from '../shared/faults';
import { channels, connectRabbit, makePublisher, maxAttempts, topology } from '../shared/rabbit';

type Work = { channel: Channel; close: () => Promise<void> };
let stopping = false;
process.once('SIGTERM', () => { stopping = true; });
process.once('SIGINT', () => { stopping = true; });
if (!labMode && (process.env.LAB_FAULT || process.env.LAB_BUG)) log.warn('Lab fault ignored outside LAB_MODE');

function deaths(message: ConsumeMessage) {
  const history = message.properties.headers?.['x-death'];
  if (!Array.isArray(history)) return [];
  return history.map(row => ({
    queue: String(row.queue), reason: String(row.reason), count: Number(row.count),
  }));
}

async function processMessage(ch: Channel, publish: ReturnType<typeof makePublisher>,
  runId: string, kind: string, msg: ConsumeMessage) {
  const messageId = msg.properties.messageId;
  if (!messageId || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(messageId)) {
    ch.nack(msg, false, false);
    return;
  }
  const t = topology(runId);
  const queue = kind === 'parking' ? t.parking : t.queue(kind);
  const fields = { messageId, queue, routingKey: msg.fields.routingKey, instanceId: config.instanceId };
  const history = deaths(msg);
  if (kind === 'parking') {
    await bump(runId,'dead_lettered');
    await emit(runId,'dead_lettered',{...fields, xDeath:history});
    await bump(runId,'parked');
    await emit(runId,'parked',{...fields,xDeath:history});
    ch.ack(msg);
    return;
  }

  const attempt = Number(msg.properties.headers?.['atlas-attempt'] ?? 1);
  const mutate = labMode ? process.env.LAB_BUG : undefined;
  const autoAck = mutate === 'auto-ack';
  const earlyAck = mutate === 'ack-before-db';
  const ack = () => { if (!autoAck && !earlyAck) ch.ack(msg); };
  if (earlyAck) ch.ack(msg);
  await bump(runId,'delivered');
  await emit(runId,'delivered',{...fields,attempt, redelivered:msg.fields.redelivered,
    deliveryCount:Number(msg.properties.headers?.['x-delivery-count'] ?? 0),xDeath:history});
  const slow = await readFault(runId,'slow-consumer',config.instanceId);
  if (slow) await delay(slow);

  if (await readFault(runId,'poison',messageId)) {
    if (!autoAck && !earlyAck) ch.nack(msg,false,true);
    await bump(runId,'nacked');
    await emit(runId,'nacked',{...fields,attempt,requeue:true});
    return;
  }

  if (await takeFault(runId,'consumer-fail',messageId)) {
    if (mutate === 'without-dlx') {
      if (!autoAck && !earlyAck) ch.nack(msg,false,true);
      return;
    }
    if (attempt >= maxAttempts) {
      if (!autoAck && !earlyAck) ch.nack(msg,false,false);
      await bump(runId,'nacked');
      await emit(runId,'nacked',{...fields,attempt,requeue:false});
      return;
    }

    // Publish the next durable attempt with confirm before acknowledging the
    // old delivery. A crash between the two is not atomic; inbox still dedups.
    await publish(t.retryExchange(attempt),msg.fields.routingKey,messageId,msg.content,
      { 'atlas-attempt': attempt + 1 });
    await bump(runId,'retry_scheduled');
    await emit(runId,'retry_scheduled',{...fields,attempt,nextAttempt:attempt+1});
    ack();
    return;
  }

  await tx(async db => {
    if (mutate !== 'without-inbox') {
      const insert = await db.query(
        'INSERT INTO processed_messages VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [runId,queue,messageId]);
      if (!insert.rowCount) {
        await bump(runId,'duplicate_skipped',db);
        await emit(runId,'duplicate_skipped',fields,db);
        return;
      }
    }
    await db.query('INSERT INTO notifications_sent(run_id,queue_name,message_id,routing_key) VALUES($1,$2,$3,$4)',
      [runId,queue,messageId,msg.fields.routingKey]);
  });
  if (await takeFault(runId,'consumer-crash-before-ack')) process.exit(23);
  if (await takeFault(runId,'close-channel-before-ack')) {
    // RabbitMQ sends a channel exception for a passive check of an absent
    // queue. The supervisor creates a replacement; unfinished delivery requeues.
    try { await ch.checkQueue('absent.' + runId); } catch { /* broker closed channel */ }
    return;
  }
  ack();
  await bump(runId,'acked');
  await emit(runId,'acked',{...fields,attempt});
}

async function main() {
  while (!stopping) {
    let model: Awaited<ReturnType<typeof connectRabbit>> | undefined;
    const work = new Map<string, Work>();
    try {
      model = await connectRabbit(config.rabbit);
      let disconnected = false;
      model.on('close', () => { disconnected = true; });
      const publisherChannel = await model.createConfirmChannel();
      const publish = makePublisher(publisherChannel);
      publisherChannel.once('close', () => { disconnected = true; });

      while (!disconnected && !stopping) {
        const {rows} = await pool.query<{run_id:string}>('SELECT run_id FROM runs WHERE ready AND expires_at>now()');
        const live = new Set(rows.map(row=>row.run_id));
        for (const [id, worker] of work) if (!live.has(id)) {
          await worker.close();
          work.delete(id);
        }

        for (const id of live) if (!work.has(id)) {
          const ch = await model.createChannel();
          ch.on('error', () => {});
          ch.once('close', () => {
            work.delete(id);
            void bump(id,'consumer_cancelled').then(()=>
              emit(id,'consumer_cancelled',{instanceId:config.instanceId}),
            ).catch(()=>{});
          });
          await ch.prefetch(labMode && process.env.LAB_BUG === 'unlimited-prefetch' ? 0 : config.prefetch);
          const t = topology(id);
          work.set(id, {channel:ch, close:()=>ch.close().catch(()=>{})});
          const wanted = process.env.CONSUMER_QUEUE;
          for (const kind of [...channels,'audit','parking']) {
            if (wanted && wanted !== kind) continue;
            await ch.consume(kind === 'parking' ? t.parking : t.queue(kind), message => {
              if (!message) { void ch.close().catch(()=>{}); return; }
              void processMessage(ch,publish,id,kind,message).catch(() => {
                // Do not acknowledge uncertain DB or broker writes. Closing the
                // channel redelivers unfinished messages and starts recovery.
                void ch.close().catch(()=>{});
              });
            }, { noAck: labMode && process.env.LAB_BUG === 'auto-ack' });
          }
        }
        await delay(150);
      }
    } catch {
      if (!stopping) log.warn('RabbitMQ consumer reconnecting');
    } finally {
      await Promise.allSettled([...work.values()].map(worker=>worker.close()));
      await model?.close().catch(()=>{});
    }
    if (!stopping) await delay(250);
  }
  await pool.end();
}
main().catch(()=> { log.error('RabbitMQ consumer failed'); process.exitCode = 1; });
