// Adapted from labs/kafka-outbox/src/shared/kafka.ts, backend-atlas cec1cb4.
import { KafkaJS, KafkaConsumer, type Message } from '@confluentinc/kafka-javascript';
import { config, delay, log } from './config';
import { headers, type OrderEvent } from './events';

export function topics(run:string) {
  const suffix = run.slice(0,8);
  return {orders:'rp.'+suffix+'.orders',group:'reporting.'+suffix,backfill:'backfill.'+suffix};
}
export type Admin = KafkaJS.Admin;
export type Producer = KafkaJS.Producer;
export function kafka(broker=config.broker) {
  return new KafkaJS.Kafka({'bootstrap.servers':broker,'client.id':config.instanceId,
    'allow.auto.create.topics':false,'log_level':3});
}
export async function producer(broker=config.broker) {
  const p = kafka(broker).producer({partitioner:'murmur2_random','enable.idempotence':true,
    'max.in.flight.requests.per.connection':1,acks:-1,'linger.ms':1});
  await p.connect();
  return p;
}
export async function send(p:Producer,run:string,events:OrderEvent[]) {
  const acks = await p.send({topic:topics(run).orders,messages:events.map(e => ({
    key:e.orderId, value:JSON.stringify(e), headers:headers(run,e),
  }))});
  if (!acks.length || acks.some(a=>a.errorCode)) throw new Error('Kafka delivery failed');
}
export async function createTopics(admin:Admin,run:string,retention?:string) {
  const topic = topics(run).orders;
  await admin.createTopics({topics:[{topic,numPartitions:3,replicationFactor:1,configEntries:[
    {name:'message.timestamp.type',value:'LogAppendTime'},
    ...retention ? [{name:'retention.ms',value:retention},{name:'segment.ms',value:'100'},
      {name:'file.delete.delay.ms',value:'100'}] : [],
  ]}]});
  for (let i=0;i<100;i++) {
    const md = await admin.fetchTopicMetadata({topics:[topic],timeout:3000});
    if (md[0]?.partitions.length===3 && md[0].partitions.every(p=>p.leader>=0)) return;
    await delay(100);
  }
  throw new Error('Missing topic leaders');
}
export async function reader(group:string) {
  const c = new KafkaConsumer({
    'bootstrap.servers':config.broker,'client.id':config.instanceId,'group.id':group,
    'group.protocol':'classic','session.timeout.ms':6000,'heartbeat.interval.ms':1000,
    'allow.auto.create.topics':false,'enable.auto.commit':false,'enable.auto.offset.store':false,
    'fetch.wait.max.ms':30,
  },{'auto.offset.reset':'earliest'});
  c.setDefaultConsumeTimeout(120);
  c.on('event.error',err=>log.warn({group,code:err.code},'Kafka consumer error'));
  await new Promise<void>((resolve,reject)=>c.connect({},err=>err?reject(err):resolve()));
  return c;
}
export function poll(c:KafkaConsumer) {
  return new Promise<Message|undefined>((resolve,reject)=>
    c.consume(1,(err,records)=>err?reject(err):resolve(records[0])));
}
export function disconnect(c:KafkaConsumer) {
  return new Promise<void>(resolve=>c.disconnect(()=>resolve()));
}

async function inspect(admin:Admin, run:string) {
  const {group,backfill,orders} = topics(run);
  const {groups,errors} = await admin.listGroups();
  if (errors.length) throw errors[0];
  async function describe(id:string) {
    const known = groups.some(g=>g.groupId===id);
    const details = known ? (await admin.describeGroups([id])).groups[0] : undefined;
    if (details?.error) throw details.error;
    const members = (details?.members ?? []).map(m=>({
      instanceId:m.clientId, partitions:m.assignment.topicPartitions.map(p=>p.partition).sort(),
    }));
    const offsets = known ? (await admin.fetchOffsets({groupId:id,topics:[{topic:orders,partitions:[0,1,2]}]}))[0].partitions : [];
    return {id,members,offsets};
  }
  const main = await describe(group);
  const replay = await describe(backfill);
  const ends = await admin.fetchTopicOffsets(orders);
  if (ends.length!==3) throw new Error('Incomplete broker metadata');
  const partitions = ends.map(p=>({partition:p.partition,highWatermark:Number(p.high),lowWatermark:Number(p.low)}))
    .sort((a,b)=>a.partition-b.partition);
  function view({id,members,offsets}:typeof main) {
    return {id,members,committed:partitions.map(p=>{
      const row = offsets.find(o=>o.partition===p.partition);
      if (row?.error) throw row.error;
      const offset = row && Number(row.offset)>=0 ? Number(row.offset) : null;
      return {partition:p.partition,offset,lag:p.highWatermark-Math.max(p.lowWatermark,offset ?? 0)};
    })};
  }
  return {topics:[{name:orders,partitions}],group:view(main),backfill:view(replay)};
}
export async function snapshotKafka(admin:Admin,run:string) {
  for (let i=0;;i++) {
    try { return await inspect(admin,run); }
    catch (err) {
      if (i>=15) throw err;
      log.warn({run},'Kafka admin snapshot unavailable');
      await delay(200);
    }
  }
}
