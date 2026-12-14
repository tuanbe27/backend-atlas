import { randomUUID } from 'node:crypto';
import { KafkaConsumer, type Message } from '@confluentinc/kafka-javascript';
import type { Admin } from '../shared/kafka';
export interface RecordRead {
  key:string | null; value:string | null; partition:number; offset:number; headers:Record<string,string>;
}
// Capture bounded high watermarks before reading. An EOF, not a count of messages,
// closes a partition: compaction can leave arbitrary holes between offsets.
export async function readTopic(broker:string, admin:Admin, topic:string) {
  const ends = await admin.fetchTopicOffsets(topic);
  const consumer = new KafkaConsumer({
    'bootstrap.servers':broker, 'group.id':'inspection.'+randomUUID(), 'enable.auto.commit':false,
    'enable.partition.eof':true, 'allow.auto.create.topics':false, 'fetch.wait.max.ms':20,
  }, {});
  const records: RecordRead[] = [];
  try {
    await new Promise<void>((resolve,reject) => consumer.connect({},err=>err ? reject(err) : resolve()));
    const pending = new Map(ends.filter(e=>Number(e.high)>Number(e.low)).map(e=>[e.partition,Number(e.high)]));
    if (!pending.size) return records;
    await new Promise<void>((resolve,reject) => {
      const timer = setTimeout(()=>reject(new Error('Topic read timed out: '+topic)),15000);
      consumer.on('data',(m: Message) => {
        if (m.offset >= (pending.get(m.partition) ?? -1)) return;
        const headers: Record<string,string> = {};
        for (const h of m.headers ?? []) for (const [k,v] of Object.entries(h)) headers[k]=String(v);
        records.push({key:m.key?.toString() ?? null,value:m.value?.toString() ?? null,
          partition:m.partition,offset:m.offset,headers});
      });
      consumer.on('partition.eof',e=>{
        if (e.offset >= (pending.get(e.partition) ?? Infinity)) pending.delete(e.partition);
        if (!pending.size) { clearTimeout(timer); resolve(); }
      });
      consumer.assign(ends.map(e=>({topic,partition:e.partition,offset:Number(e.low)})));
      consumer.consume();
    });
    return records;
  } finally {
    await new Promise<void>(resolve => consumer.disconnect(()=>resolve()));
  }
}
