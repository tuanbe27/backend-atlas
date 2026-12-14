import type { Message, TopicPartitionOffset } from '@confluentinc/kafka-javascript';
import { config } from '../shared/config';
import { pool } from '../shared/db';
import type { OrderEvent } from '../shared/events';
import { type Admin, disconnect, poll, reader, topics } from '../shared/kafka';
import { record } from '../shared/metrics';
import { ingest } from './ingest';

// The delivery fault remembers only the missing interval and the affected key,
// never the amount, status, version or payload needed to reconstruct the order.
export async function skip(run:string,m:Message) {
  const e:OrderEvent = JSON.parse(m.value!.toString());
  await pool.query(`INSERT INTO gaps(run_id,partition,first_offset,from_ts,to_ts,order_id,shop,bucket_hour)
    VALUES ($1,$2,$3,$4,$4::timestamptz+interval '1 ms',$5,$6,
      coalesce((SELECT bucket_hour FROM order_state WHERE run_id=$1 AND order_id=$5),
        date_trunc('hour',$7::timestamptz,'UTC'))) ON CONFLICT DO NOTHING`,
    [run,m.partition,m.offset,new Date(m.timestamp!),e.orderId,e.shop,e.occurredAt]);
}

async function discover(run:string) {
  // A pending version may have no known delivery boundary. Replay from the
  // last applied offset (or run start), not the later payload's event time.
  await pool.query(`INSERT INTO gaps(run_id,partition,first_offset,from_ts,to_ts,order_id,shop,bucket_hour,missing_version)
    SELECT DISTINCT ON (p.order_id) p.run_id,p.partition,coalesce(prev.kafka_offset+1,0),r.created_at,p.added_at,p.order_id,p.event->>'shop',
      coalesce(s.bucket_hour,date_trunc('hour',(p.event->>'occurredAt')::timestamptz,'UTC')), coalesce(s.version,0)+1
    FROM pending_events p JOIN runs r USING(run_id) LEFT JOIN order_state s USING(run_id,order_id)
    LEFT JOIN order_events prev ON prev.run_id=p.run_id AND prev.order_id=p.order_id AND prev.version=s.version
    WHERE p.run_id=$1 AND p.added_at<now()-$2*interval '1 ms'
      AND NOT EXISTS (SELECT FROM gaps g WHERE g.run_id=p.run_id AND g.order_id=p.order_id)
    ORDER BY p.order_id,p.version,prev.kafka_offset
    ON CONFLICT DO NOTHING`,[run,config.gap]);
  return (await pool.query(`SELECT * FROM gaps WHERE run_id=$1 AND NOT unrecoverable
    AND detected_at<=now()-$2*interval '1 ms' ORDER BY partition,first_offset`,[run,config.gap])).rows;
}

export async function reconcile(run:string,admin:Admin) {
  const gaps = await discover(run);
  if (!gaps.length) return;
  const {orders:topic,backfill} = topics(run);
  const ends = await admin.fetchTopicOffsets(topic);
  const c = await reader(backfill);
  try {
    for (const end of ends) {
      const partition = end.partition;
      const missing = gaps.filter(g=>g.partition===partition);
      if (!missing.length) continue;
      const low = Number(end.low);
      const high = Number(end.high);
      const fields = {partition,low,high,from:missing[0].from_ts,to:missing.at(-1).to_ts};
      await record(run,'gap_detected',{...fields,missingOffsets:missing.map(g=>Number(g.first_offset))});
      for (const g of missing.filter(g=>Number(g.first_offset)<low)) {
        await pool.query('UPDATE gaps SET unrecoverable=true WHERE run_id=$1 AND partition=$2 AND first_offset=$3 AND order_id=$4',
          [run,partition,g.first_offset,g.order_id]);
        await record(run,'gap_unrecoverable',{...fields,from:g.from_ts,to:g.to_ts,orderId:g.order_id,
          offset:Number(g.first_offset)});
      }
      const first = missing.find(g=>Number(g.first_offset)>=low);
      if (!first) continue;
      const stamp = new Date(first.from_ts).getTime()-60000;
      const [seek] = await new Promise<TopicPartitionOffset[]>((resolve,reject)=>
        c.offsetsForTimes([{topic,partition,offset:stamp}],10000,(err,result)=>err?reject(err):resolve(result)));
      const start = Math.max(low,Math.min(Number(first.first_offset),seek.offset<0?low:seek.offset));
      await record(run,'backfill_started',{...fields,start,group:backfill});
      c.assign([{topic,partition,offset:start}]);
      let position = start;
      const deadline = Date.now()+30000;
      while (position<high) {
        if (Date.now()>deadline) throw new Error('Backfill timeout');
        const message = await poll(c);
        if (!message || message.partition!==partition) continue;
        if (message.offset>=high) break;
        await ingest(run,message,true);
        position = message.offset+1;
      }
      c.commitSync({topic,partition,offset:position});
      c.unassign();
      await pool.query('UPDATE gaps SET detected_at=now() WHERE run_id=$1 AND partition=$2 AND NOT unrecoverable',[run,partition]);
      await record(run,'backfill_completed',{...fields,start,position,group:backfill});
    }
  } finally { await disconnect(c); }
}
