import { CODES, KafkaConsumer, type Message } from '@confluentinc/kafka-javascript';
import { config, delay, log } from '../shared/config';
import { activeRuns, pool } from '../shared/db';
import { producer, type Producer, topics } from '../shared/kafka';
import { inc } from '../shared/metrics';
import { emit } from '../shared/trace';
import { handle } from './handle';

async function consume(runId: string, dlt: Producer, signal: AbortSignal) {
  const { group, orders } = topics(runId);
  const consumer = new KafkaConsumer({
    'bootstrap.servers': config.broker, 'client.id': config.instanceId, 'group.id': group,
    'group.protocol': 'classic', 'partition.assignment.strategy': 'range',
    'session.timeout.ms': 6000, 'heartbeat.interval.ms': 1000,
    'allow.auto.create.topics': false, 'enable.auto.commit': false, 'enable.auto.offset.store': false,
    'fetch.wait.max.ms': 50, rebalance_cb: true,
  }, { 'auto.offset.reset': 'earliest' });
  consumer.setDefaultConsumeTimeout(100);

  // rebalance_cb:true lets the native client assign/unassign. Drain notifications
  // in callback order before delivering the next record to the projection.
  const changes: { type: string; partitions: number[] }[] = [];
  consumer.on('rebalance', (err, assignment) => {
    const type = err.code === CODES.ERRORS.ERR__ASSIGN_PARTITIONS ? 'partitions_assigned' : 'partitions_revoked';
    changes.push({ type, partitions: assignment.map(p => p.partition).sort() });
  });
  async function reportChanges() {
    for (const { type, partitions } of changes.splice(0)) {
      if (type === 'partitions_assigned') await inc(runId, 'rebalances');
      await emit(runId, type, { partitions });
    }
  }
  consumer.on('event.error', err => log.warn({ runId, code: err.code }, 'Kafka consumer error'));
  try {
    await new Promise<void>((resolve, reject) => consumer.connect({}, err => err ? reject(err) : resolve()));
    consumer.subscribe([orders]);
    while (!signal.aborted) {
      // Poll one record at a time; never commit past an in-flight retry or failed DLT send.
      const message = await new Promise<Message | undefined>((resolve, reject) =>
        consumer.consume(1, (err, messages) => err ? reject(err) : resolve(messages[0])));
      await reportChanges();
      if (!message || signal.aborted) continue;
      const delivery = await handle(runId, message, dlt);
      consumer.commitSync({ topic: orders, partition: message.partition, offset: message.offset + 1 });
      await emit(runId, 'offset_committed', { ...delivery, committedOffset: message.offset + 1 });
    }
  } finally {
    await new Promise<void>(resolve => consumer.disconnect(() => resolve()));
    await reportChanges();
  }
}

async function main() {
  let stopping = false;
  process.once('SIGINT', () => { stopping = true; });
  process.once('SIGTERM', () => { stopping = true; });
  const workers = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const dlt = await producer();
  try {
    while (!stopping) {
      const runs = await activeRuns();
      for (const [id, worker] of workers) if (!runs.includes(id)) worker.controller.abort();
      for (const runId of runs) {
        if (workers.has(runId)) continue;
        const controller = new AbortController();
        const done = consume(runId, dlt, controller.signal)
          .catch(err => log.warn({ runId, code: err.code }, 'Rejoining from committed offsets if still active'))
          .finally(() => workers.delete(runId));
        workers.set(runId, { controller, done });
      }
      await delay(200);
    }
  } finally {
    for (const worker of workers.values()) worker.controller.abort();
    await Promise.all(Array.from(workers.values(), worker => worker.done));
    await dlt.disconnect();
  }
}

main().catch(() => {
  log.error('Projector stopped unexpectedly');
  process.exitCode = 1;
}).finally(() => pool.end());
