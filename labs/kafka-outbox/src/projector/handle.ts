import { createHash } from 'node:crypto';
import type { Message } from '@confluentinc/kafka-javascript';
import { config, delay } from '../shared/config';
import { tx } from '../shared/db';
import type { OrderEvent } from '../shared/events';
import { takeFault, takeLocalFault } from '../shared/faults';
import { type Producer, send, topics } from '../shared/kafka';
import { inc } from '../shared/metrics';
import { emit } from '../shared/trace';
import { type Delivery, project, VersionGap } from './project';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function decode(message: Message): OrderEvent | undefined {
  try {
    const e = JSON.parse(message.value?.toString() ?? 'null');
    if (e && uuid.test(e.eventId) && uuid.test(e.orderId) && e.orderId === message.key?.toString()
      && ['order.created','order.updated','order.cancelled'].includes(e.type)
      && Number.isSafeInteger(e.version) && e.version > 0 && /^[a-z0-9-]+\.myshopify\.com$/.test(e.shop)
      && typeof e.data?.status === 'string' && Number.isInteger(e.data.totalCents)
      && e.data.totalCents >= 0 && e.data.totalCents <= 10_000_000) return e;
  } catch {
    // Malformed JSON follows the same bounded retry/DLT path, never a poll-loop crash.
  }
}

async function deadLetter(runId: string, message: Message, delivery: Delivery, producer: Producer, error: string) {
  const { eventId, partition, offset } = delivery;
  const { attempts } = config;
  const ack = await send(producer, runId, topics(runId).dlt, message.key?.toString() ?? eventId,
    message.value?.toString() ?? null, {
      'run-id': runId, 'event-id': eventId, 'event-type': delivery.eventType ?? 'invalid', 'source-topic': message.topic,
      'source-partition': String(partition), 'source-offset': String(offset), attempts: String(attempts), error,
    });
  await tx(async db => {
    const saved = await db.query(`INSERT INTO dlt_records(run_id,event_id,source_partition,source_offset,attempts,error)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [runId, eventId, partition, offset, attempts, error]);
    if (saved.rowCount) {
      await inc(runId, 'dlt_written', db);
      await emit(runId, 'dlt_written', {
        ...delivery, dltPartition: ack.partition, dltOffset: ack.offset, attempts, error,
      }, db);
    }
  });
}

async function crashIfArmed(runId: string, name: string) {
  if (takeLocalFault(name) || await takeFault(runId, name) !== undefined) process.exit(1);
}

export async function handle(runId: string, message: Message, producer: Producer) {
  const { partition, offset } = message;
  const event = decode(message);
  // If even the id is unreadable, keep the DLT row stable across redelivery.
  const header = message.headers?.find(h => h['event-id'])?.['event-id']?.toString();
  const eventId = event?.eventId ?? (header && uuid.test(header) ? header :
    createHash('sha256').update([runId, partition, offset].join(':')).digest('hex').slice(0, 32));
  const delivery = { eventId, eventType: event?.type, orderId: event?.orderId, version: event?.version, partition, offset };
  await inc(runId, 'messages_consumed');
  await emit(runId, 'message_consumed', delivery);
  await crashIfArmed(runId, 'projector-crash-before-db');
  const poison = event && (takeLocalFault('poison:' + event.orderId)
    || await takeFault(runId, 'poison', event.orderId) !== undefined);

  for (let attempt = 1; attempt <= config.attempts; attempt++) {
    try {
      if (!event || poison) throw new Error('Invalid order');
      await project(runId, event, delivery);
      break;
    } catch (e) {
      const error = e instanceof VersionGap ? 'version_gap' :
        poison ? 'poison' : !event ? 'invalid_event' : 'projection_failed';
      if (e instanceof VersionGap && attempt === 1) {
        await inc(runId, 'version_gap');
        await emit(runId, 'version_gap', { ...delivery, expectedVersion: e.expectedVersion });
      }
      if (attempt === config.attempts) {
        await deadLetter(runId, message, delivery, producer, error);
        break;
      }
      await inc(runId, 'consumer_retries');
      await emit(runId, 'consumer_retry', { ...delivery, attempt, error });
      await delay(Math.min(attempt * 100, 1000));
    }
  }
  await crashIfArmed(runId, 'projector-crash-after-db');
  return delivery;
}
