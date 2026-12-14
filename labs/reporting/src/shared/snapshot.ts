import type { Pool } from 'pg';

export async function snapshot(pool:Pool,runId:string) {
  const {rows:[db]} = await pool.query(`
    SELECT
      (SELECT count(*)::int FROM order_events WHERE run_id=$1) raw_count,
      (SELECT coalesce(jsonb_agg(s ORDER BY order_id),'[]') FROM order_state s WHERE run_id=$1) order_state,
      (SELECT coalesce(jsonb_agg(s ORDER BY shop,bucket_hour),'[]') FROM shop_hourly s WHERE run_id=$1) shop_hourly,
      (SELECT coalesce(jsonb_agg(s ORDER BY event_id),'[]') FROM late_events s WHERE run_id=$1) late_events,
      (SELECT coalesce(jsonb_agg(s ORDER BY order_id,version),'[]') FROM pending_events s WHERE run_id=$1) pending_events,
      (SELECT coalesce(jsonb_agg(s ORDER BY partition),'[]') FROM consumer_offsets s WHERE run_id=$1) consumer_offsets,
      (SELECT coalesce(jsonb_agg(s ORDER BY partition,first_offset),'[]') FROM gaps s WHERE run_id=$1) gaps,
      (SELECT coalesce(jsonb_agg(s ORDER BY shop,bucket_hour,revision),'[]')
        FROM warehouse.shop_hourly_v s WHERE run_id=$1) AS "warehouse.shop_hourly_v",
      (SELECT jsonb_agg(s) FROM run_metrics s WHERE run_id=$1) run_metrics`,[runId]);
  return {db,metrics:db.run_metrics[0]};
}
