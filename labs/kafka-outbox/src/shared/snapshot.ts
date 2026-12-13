import type { Pool } from 'pg';

export async function snapshot(pool: Pool, runId:string) {
  const { rows:[db] } = await pool.query(`
    SELECT
      (SELECT coalesce(jsonb_agg(o ORDER BY order_id),'[]') FROM orders o WHERE run_id=$1) orders,
      (SELECT coalesce(jsonb_agg(o ORDER BY id),'[]') FROM
         (SELECT id,event_id,aggregate_id,event_type,created_at,published_at,attempts,last_error
          FROM outbox WHERE run_id=$1) o) outbox,
      (SELECT coalesce(jsonb_agg(p ORDER BY order_id),'[]') FROM order_projection p WHERE run_id=$1) order_projection,
      (SELECT coalesce(jsonb_agg(s ORDER BY shop),'[]') FROM shop_totals s WHERE run_id=$1) shop_totals,
      (SELECT coalesce(jsonb_agg(d ORDER BY created_at),'[]') FROM dlt_records d WHERE run_id=$1) dlt_records,
      (SELECT coalesce(jsonb_agg(m),'[]') FROM run_metrics m WHERE run_id=$1) run_metrics`,[runId]);
  return {db,metrics:db.run_metrics[0] ?? null};
}
