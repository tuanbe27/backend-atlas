import { CODES, KafkaJS } from '@confluentinc/kafka-javascript';
import { config, delay } from './config';
import { takeFault } from './faults';
import { topics } from './topics';
export { topics };
export type Admin = KafkaJS.Admin;
export type Producer = KafkaJS.Producer;

export function kafka(broker = config.broker) {
  return new KafkaJS.Kafka({ 'bootstrap.servers':broker, 'client.id':config.instanceId,
    'allow.auto.create.topics':false, 'log_level':3 });
}
export async function producer(broker = config.broker) {
  const p = kafka(broker).producer({ partitioner:'murmur2_random', 'enable.idempotence':true,
    'max.in.flight.requests.per.connection':1, acks:-1, 'linger.ms':1 });
  await p.connect();
  return p;
}
export async function send(p: Producer, runId: string, topic: string, key: string, value: string | null,
  headers: Record<string,string>, partition?: number) {
  if (await takeFault(runId,'kafka-fail-send') !== undefined) throw new Error('Injected send failure');
  const [ack] = await p.send({topic,messages:[{ key,value,headers,...partition === undefined ? {} : {partition} }]});
  if (ack.errorCode || (ack.baseOffset ?? ack.offset) === undefined) throw new Error('Missing broker acknowledgement');
  return {partition:ack.partition,offset:Number(ack.baseOffset ?? ack.offset)};
}
export async function createTopics(admin: Admin, runId: string) {
  const t = topics(runId);
  const clean = process.env.NODE_ENV === 'test' ? [
    {name:'segment.ms',value:'500'}, {name:'min.cleanable.dirty.ratio',value:'0.01'},
    {name:'delete.retention.ms',value:'5000'}, {name:'min.compaction.lag.ms',value:'0'},
  ] : [];
  await admin.createTopics({ topics:[
    { topic:t.orders, numPartitions:3, replicationFactor:1 },
    { topic:t.dlt, numPartitions:1, replicationFactor:1 },
    { topic:t.state, numPartitions:3, replicationFactor:1,
      configEntries:[{name:'cleanup.policy',value:'compact'}, ...clean] },
  ] });
  // CreateTopics can be acknowledged before leaders are visible to clients.
  // Do not expose this run to an API caller or worker until all seven exist.
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const metadata = await admin.fetchTopicMetadata({topics:[t.orders,t.dlt,t.state],timeout:3000});
      if (metadata.length === 3 && metadata.every(m =>
        m.partitions.length === (m.name === t.dlt ? 1 : 3) && m.partitions.every(p=>p.leader >= 0))) return;
    } catch (e) {
      const transient = [CODES.ERRORS.ERR_UNKNOWN_TOPIC_OR_PART, CODES.ERRORS.ERR_LEADER_NOT_AVAILABLE];
      if (!transient.includes((e as {code:number}).code)) throw e;
    }
    await delay(100);
  }
  throw new Error('Topic leaders not ready');
}
export async function snapshotKafka(admin: Admin, runId: string) {
  const t = topics(runId);
  // On a fresh single broker the group coordinator need not exist yet.
  // Do not describe a nonexistent group while __consumer_offsets initializes.
  const all = await Promise.all([t.orders,t.dlt,t.state].map(async name => ({
    name, partitions:(await admin.fetchTopicOffsets(name)).map(p =>
      ({partition:p.partition, highWatermark:Number(p.high)})).sort((a,b)=>a.partition-b.partition),
  })));
  const {groups,errors} = await admin.listGroups();
  if (errors.length) throw new Error('Cannot inspect groups');
  const known = groups.some(g=>g.groupId===t.group);
  const offsets = known ? await admin.fetchOffsets({groupId:t.group,topics:[{topic:t.orders,partitions:[0,1,2]}]}) : [];
  const group = known ? (await admin.describeGroups([t.group])).groups[0] : undefined;
  if (group?.error) throw new Error('Cannot describe group');
  const members = (group?.members ?? []).map(m => ({
    instanceId:m.clientId, partitions:m.assignment.topicPartitions.map(p => p.partition).sort(),
  }));
  const committed = all[0].partitions.map(({partition,highWatermark}) => {
    const raw = offsets[0]?.partitions.find(p=>p.partition===partition);
    if (raw?.error) throw new Error('Group offset unavailable');
    const offset = raw && Number(raw.offset)>=0 ? Number(raw.offset) : null;
    return { partition, offset, lag:highWatermark-(offset ?? 0) };
  });
  return {topics:all, group:{id:t.group,members,committed}};
}
