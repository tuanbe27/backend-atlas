import { KafkaConsumer, type Message } from '@confluentinc/kafka-javascript';
import { admin, close, emit, names, producer, takeFault } from '../shared/core';
import { offsets } from '../shared/stream';
import { bulk } from './bulk';

// The parent serializes writers per run. One short-lived worker owns every
// partition of this group up to the immutable end offsets sampled below.
export async function drain(id: string, phase: string) {
  const n = names(id);
  const replay = phase === 'replay';
  const group = phase !== 'v1' ? n.replay : n.group;
  const { committed, lag } = await offsets(n.topic, group);
  if (!lag) return;
  const c = new KafkaConsumer({
    'metadata.broker.list': 'kafka:9092', 'group.id': group,
    'enable.auto.commit': false, 'enable.auto.offset.store': false, 'allow.auto.create.topics': false,
  }, {});
  await new Promise<void>((resolve, reject) => c.connect({}, err => err ? reject(err) : resolve()));
  try {
    c.setDefaultConsumeTimeout(250);
    c.assign(committed.map(p => ({ topic: n.topic, partition: p.partition, offset: p.offset ?? 0 })));
    const until = Date.now() + 90000;
    let remaining = lag;
    while (remaining) {
      const size = Math.min(remaining, 100);
      const messages: Message[] = [];
      while (messages.length < size) {
        if (Date.now() > until) throw new Error('Timed out draining Kafka');
        const received = await new Promise<Message[]>((resolve, reject) =>
          c.consume(size - messages.length, (err, rows) => err ? reject(err) : resolve(rows)));
        messages.push(...received);
      }
      const next = new Map<number, number>();
      for (const m of messages) next.set(m.partition, m.offset + 1);
      const positions = [...next].map(([partition, offset]) => ({ topic: n.topic, partition, offset }));
      await bulk(id, replay ? n.v2 : n.write, messages, replay, group);
      if (!replay && await takeFault(id, 'indexer-crash-after-bulk')) process.kill(process.pid, 'SIGKILL');
      c.commitSync(positions);
      await emit(id, 'offset_committed', { group, positions, size });
      remaining -= size;
    }
  } finally {
    await new Promise<void>(resolve => c.disconnect(() => resolve()));
  }
}

async function main() {
  await Promise.all([admin.connect(), producer.connect()]);
  try { await drain(process.argv[2], process.argv[3]); }
  finally { await close(); }
}
if (require.main === module) main().catch(e => { console.error(e.name, e.message); process.exitCode = 1; });
