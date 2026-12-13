import { headers, type OrderEvent } from '../shared/events';
import { send, topics, type Producer } from '../shared/kafka';
import { inc } from '../shared/metrics';
import { emit } from '../shared/trace';

export async function publishState(p: Producer, runId: string, event: OrderEvent) {
  const topic = topics(runId).state;
  // Kafka needs a null value, not the four bytes of JSON.stringify(null).
  const value = event.type === 'order.cancelled' ? null : JSON.stringify(event);
  const ack = await send(p, runId, topic, event.orderId, value, headers(runId, event));
  if (value === null) {
    await inc(runId, 'tombstones_published');
    await emit(runId, 'tombstone_published', {
      topic, orderId: event.orderId, eventId: event.eventId, version: event.version, ...ack,
    });
  }
  return ack;
}
