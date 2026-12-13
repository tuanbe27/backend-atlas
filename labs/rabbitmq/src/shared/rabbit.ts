import { randomUUID } from 'node:crypto';
import { connect, type Channel, type ConfirmChannel, type Message } from 'amqplib';

export const channels = ['email', 'sms', 'webhook-out'] as const;
export const retryDelays = [250, 750] as const;
export const maxAttempts = retryDelays.length + 1;
export const deliveryLimit = 4;
export type ChannelKind = typeof channels[number];
export type ExchangeKind = 'notify' | 'audit' | 'ops';

export function topology(runId: string) {
  const prefix = runId.slice(0, 8);
  return {
    notify: 'notify.' + prefix,
    audit: 'audit.' + prefix,
    ops: 'ops.' + prefix,
    dlx: 'dlx.' + prefix,
    parking: 'parking.' + prefix,
    queue: (name: string) => name + '.' + prefix,
    retry: (attempt: number) => 'retry.' + prefix + '.' + attempt,
    retryExchange: (attempt: number) => 'retry-x.' + prefix + '.' + attempt,
  };
}

export async function connectRabbit(url: string) {
  const model = await connect(url);
  // Consumers own recovery when a model closes; Node must not treat a broker
  // transport error as an unhandled EventEmitter exception.
  model.on('error', () => {});
  return model;
}

export async function declareRun(ch: Channel, runId: string, poisonLimit = deliveryLimit) {
  const t = topology(runId);
  for (const [name, kind] of [
    [t.notify, 'topic'], [t.audit, 'fanout'], [t.ops, 'direct'], [t.dlx, 'topic'],
  ] as const) await ch.assertExchange(name, kind, { durable: true });

  await ch.assertQueue(t.parking, { durable: true });
  await ch.bindQueue(t.parking, t.dlx, '#');
  for (const name of channels) {
    const q = t.queue(name);
    await ch.assertQueue(q, { durable: true, deadLetterExchange: t.dlx,
      arguments: { 'x-queue-type': 'quorum', 'x-delivery-limit': poisonLimit } });
    await ch.bindQueue(q, t.notify, 'order.*.' + name);
  }
  await ch.assertQueue(t.queue('audit'), { durable: true, deadLetterExchange: t.dlx,
    arguments: { 'x-queue-type': 'classic' } });
  await ch.bindQueue(t.queue('audit'), t.audit, '');
  await ch.bindQueue(t.queue('audit'), t.ops, 'ops.inspect');

  for (const [i, delay] of retryDelays.entries()) {
    const slot = i + 1;
    // A fanout exchange per delay preserves the original routing key while
    // selecting just one waiting queue. An expiry routes to the topic again.
    await ch.assertExchange(t.retryExchange(slot), 'fanout', { durable: true });
    await ch.assertQueue(t.retry(slot), { durable: true, messageTtl: delay,
      deadLetterExchange: t.notify });
    await ch.bindQueue(t.retry(slot), t.retryExchange(slot), '');
  }
}

export async function dropRun(ch: Channel, runId: string) {
  const t = topology(runId);
  for (const name of [...channels, 'audit']) await ch.deleteQueue(t.queue(name));
  for (const [i] of retryDelays.entries()) await ch.deleteQueue(t.retry(i + 1));
  await ch.deleteQueue(t.parking);
  for (const name of [t.notify, t.audit, t.ops, t.dlx,
    ...retryDelays.map((_, i) => t.retryExchange(i + 1))]) await ch.deleteExchange(name);
}

export class Unroutable extends Error {
  constructor() { super('No queue matches this routing key'); }
}

export function makePublisher(ch: ConfirmChannel, timeoutMs = 5000, mandatory = true) {
  const active = new Map<string, { returned: boolean; finish: (error?: Error) => void }>();
  ch.on('return', (message: Message) => {
    if (!message.properties.correlationId) return;
    const record = active.get(message.properties.correlationId);
    if (record) record.returned = true;
  });
  const closed = () => {
    for (const record of active.values()) record.finish(new Error('Publisher channel closed'));
  };
  ch.on('close', closed);
  ch.on('error', closed);

  return (exchange: string, key: string, id: string, content: Buffer,
    headers: Record<string, unknown> = {}) => new Promise<void>((resolve, reject) => {
    const correlationId = randomUUID(); // attempt identifier, not the stable message identity
    const finish = (error?: Error) => {
      if (!active.delete(correlationId)) return;
      clearTimeout(timer);
      if (error) reject(error); else resolve();
    };
    const record = { returned: false, finish };
    const timer = setTimeout(() => finish(new Error('Publisher confirmation timed out')), timeoutMs);
    active.set(correlationId, record);
    try {
      ch.publish(exchange, key, content, { messageId: id, correlationId, headers,
        deliveryMode: 2, mandatory, contentType: 'application/json' }, error => {
        finish(error || (record.returned ? new Unroutable() : undefined));
      });
    } catch {
      finish(new Error('Could not publish'));
    }
  });
}

export async function queueSnapshot(base: string, username: string, password: string, runId: string) {
  const t = topology(runId);
  const expected = new Set([t.parking, ...[...channels, 'audit'].map(name => t.queue(name)),
    ...retryDelays.map((_, i) => t.retry(i + 1))]);
  const response = await fetch(new URL('/api/queues/%2F', base), {
    headers: { Authorization: 'Basic ' + Buffer.from(username + ':' + password).toString('base64') },
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('RabbitMQ management metrics unavailable');
  const raw = await response.json() as {
    name: string; messages_ready?: number; messages_unacknowledged?: number; consumers?: number;
  }[];
  const selected = raw.filter(q => expected.has(q.name));
  if (selected.length !== expected.size || selected.some(q =>
      q.messages_ready === undefined || q.messages_unacknowledged === undefined || q.consumers === undefined)) {
    throw new Error('RabbitMQ management counters not yet available');
  }
  return selected.map(q => ({ name: q.name, ready: q.messages_ready!,
    unacknowledged: q.messages_unacknowledged!, consumers: q.consumers!,
  })).sort((a,b) => a.name.localeCompare(b.name));
}
