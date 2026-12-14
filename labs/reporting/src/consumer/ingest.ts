import type { Message } from '@confluentinc/kafka-javascript';
import type { PoolClient } from 'pg';
import { config } from '../shared/config';
import { tx } from '../shared/db';
import type { OrderEvent } from '../shared/events';
import { record } from '../shared/metrics';

function hour(iso:string) { return new Date(iso.slice(0,13)+':00:00Z'); }

async function apply(db:PoolClient,run:string,event:OrderEvent,partition:number,offset:number,watermark:Date) {
  let next:OrderEvent|undefined = event;
  while (next) {
    const e:OrderEvent = next;
    const {eventId,orderId,version,shop} = e;
    const fields = {eventId,orderId,version,shop};
    const {rows:[prev]} = await db.query(
      'SELECT * FROM order_state WHERE run_id=$1 AND order_id=$2',[run,orderId]);
    const expected = (prev?.version ?? 0)+1;
    if (version<expected) return record(run,'stale_skipped',fields,db);
    if (version>expected) {
      await db.query(`INSERT INTO pending_events(run_id,order_id,version,event,partition,kafka_offset)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[run,orderId,version,e,partition,offset]);
      return record(run,'event_pending',{...fields,expected},db);
    }
    if ((!prev && e.type!=='order.created') || (prev && (prev.shop!==shop || e.type==='order.created')))
      throw new Error('Inconsistent order identity');
    const bucket:Date = prev?.bucket_hour ?? hour(e.occurredAt);
    const late = bucket.getTime()+3600000<=watermark.getTime();
    const cancelled = e.type==='order.cancelled';
    const count = Number(!cancelled)-Number(!!prev && !prev.cancelled);
    const delta = (cancelled?0:e.data.totalCents)-(prev && !prev.cancelled?Number(prev.total_cents):0);
    await db.query(`INSERT INTO order_state VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(run_id,order_id) DO UPDATE SET version=$5,total_cents=$6,cancelled=$7`,
      [run,orderId,shop,bucket,version,e.data.totalCents,cancelled]);
    const {rows:[{revision}]} = await db.query(`INSERT INTO shop_hourly
      (run_id,shop,bucket_hour,order_count,gross_cents,revision,finalized,restatement)
      VALUES($1,$2,$3,$4,$5,1,$6,$6)
      ON CONFLICT(run_id,shop,bucket_hour) DO UPDATE SET
      order_count=shop_hourly.order_count+$4,gross_cents=shop_hourly.gross_cents+$5,
      revision=shop_hourly.revision+$6::boolean::int,restatement=shop_hourly.restatement OR $6
      RETURNING revision`,[run,shop,bucket,count,delta,late]);
    await record(run,'aggregate_updated',{...fields,bucket,delta,count,revision},db);
    if (late) {
      await db.query('INSERT INTO late_events VALUES($1,$2,$3,$4,$5)',[run,eventId,shop,bucket,revision]);
      await record(run,'late_applied',{...fields,bucket,revision},db);
    }
    const released = await db.query(`DELETE FROM pending_events WHERE run_id=$1 AND order_id=$2
      AND version=$3 RETURNING event`,[run,orderId,version+1]);
    next = released.rows[0]?.event;
    if (next) await record(run,'pending_released',{orderId,eventId:next.eventId,version:next.version},db);
  }
}

export async function ingest(run:string,m:Message,replay=false) {
  const e:OrderEvent = JSON.parse(m.value!.toString());
  const {partition,offset} = m;
  const {eventId,orderId,shop,version,occurredAt} = e;
  const fields = {partition,offset,eventId,orderId,version,replay};
  await tx(async db=>{
    await db.query('SELECT 1 FROM runs WHERE run_id=$1 FOR UPDATE',[run]);
    const key = await db.query('INSERT INTO event_keys VALUES($1,$2) ON CONFLICT DO NOTHING',[run,eventId]);
    if (!key.rowCount) await record(run,'duplicate_skipped',fields,db);
    else {
      await db.query(`INSERT INTO order_events(run_id,event_id,order_id,shop,type,version,occurred_at,
        total_cents,status,kafka_partition,kafka_offset) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [run,eventId,orderId,shop,e.type,version,occurredAt,e.data.totalCents,e.data.status,partition,offset]);
      await record(run,'event_ingested',{...fields,occurredAt},db);
      const {rows:[{watermark}]} = await db.query(`UPDATE runs SET max_seen=greatest(max_seen,$2),
        watermark=greatest(max_seen,$2)-$3*interval '1 ms' WHERE run_id=$1 RETURNING watermark`,
        [run,occurredAt,config.lateness]);
      const closed = await db.query(`UPDATE shop_hourly SET finalized=true WHERE run_id=$1 AND NOT finalized
        AND bucket_hour+interval '1 hour'<=$2 RETURNING shop,bucket_hour`,[run,watermark]);
      for (const row of closed.rows) await record(run,'bucket_finalized',{...row,watermark},db);
      await apply(db,run,e,partition,offset,watermark);
    }
    if (!replay) await db.query(`INSERT INTO consumer_offsets VALUES($1,$2,$3)
      ON CONFLICT(run_id,partition) DO UPDATE SET next_offset=greatest(consumer_offsets.next_offset,$3)`,
      [run,partition,offset+1]);
    // A seek to the requested offset is not itself proof that a missing version arrived.
    await db.query('DELETE FROM gaps g WHERE run_id=$1 AND partition=$2 AND order_id=$4 AND ' +
      '((missing_version IS NULL AND first_offset=$3) OR missing_version<=(SELECT version FROM order_state '+
      'WHERE run_id=$1 AND order_id=$4))',[run,partition,offset,orderId]);
  });
}
