import { randomUUID } from 'node:crypto';
import { delay, log } from '../shared/config';
import { tx } from '../shared/db';
import { takeFault } from '../shared/faults';
import { record } from '../shared/metrics';
import { supervise } from '../shared/worker';

async function prepare(run:string) {
  return tx(async db=>{
    await db.query('SELECT 1 FROM runs WHERE run_id=$1 FOR UPDATE',[run]);
    const {rows:[pending]} = await db.query(
      'SELECT batch_id FROM batches WHERE run_id=$1 AND checkpoint_at IS NULL',[run]);
    if (pending) return pending.batch_id as string;
    const {rows} = await db.query(`SELECT shop,bucket_hour,order_count,gross_cents,revision FROM shop_hourly
      WHERE run_id=$1 AND (finalized OR restatement) AND revision>exported_revision ORDER BY shop,bucket_hour`,[run]);
    if (!rows.length) return;
    const id = randomUUID();
    await db.query('INSERT INTO batches(batch_id,run_id,rows) VALUES ($1,$2,$3)',[id,run,JSON.stringify(rows)]);
    return id;
  });
}

async function load(id:string) {
  return tx(async db=>{
    const claimed = await db.query('INSERT INTO warehouse.loads VALUES ($1) ON CONFLICT DO NOTHING',[id]);
    if (!claimed.rowCount) return false;
    await db.query(`INSERT INTO warehouse.shop_hourly_v
      SELECT batch_id,run_id,r.* FROM batches b CROSS JOIN LATERAL jsonb_to_recordset(b.rows)
      AS r(shop text,bucket_hour timestamptz,revision int,order_count int,gross_cents bigint)
      WHERE b.batch_id=$1`,[id]);
    return true;
  });
}

async function exportRun(run:string,signal:AbortSignal) {
  while (!signal.aborted) {
    const batchId = await prepare(run);
    if (batchId) {
      const fresh = await load(batchId);
      if (await takeFault(run,'export-crash-after-write')) process.exit(72);
      await tx(async db=>{
        await db.query(`UPDATE shop_hourly s SET exported_revision=w.revision,
          restatement=s.revision>w.revision FROM warehouse.shop_hourly_v w
          WHERE w.batch_id=$1 AND (s.run_id,s.shop,s.bucket_hour)=(w.run_id,w.shop,w.bucket_hour)`,[batchId]);
        await db.query('UPDATE batches SET checkpoint_at=now() WHERE batch_id=$1',[batchId]);
        await record(run,fresh?'batch_exported':'batch_replayed',{batchId},db);
      });
    }
    await delay(200);
  }
}
supervise(exportRun).catch(err=>{ log.error({code:err.code},'Exporter stopped'); process.exitCode=1; });
