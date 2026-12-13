import { pool, type Executor } from './db';
import { emit } from './trace';

export const counters = ['event_ingested','duplicate_skipped','stale_skipped','event_pending',
  'pending_released','aggregate_updated','bucket_finalized','late_applied','batch_exported',
  'batch_replayed','gap_detected','backfill_started','backfill_completed','gap_unrecoverable',
  'offset_committed'] as const;

export async function record(run: string, name: typeof counters[number], fields: Record<string,unknown>, db: Executor = pool) {
  await db.query('UPDATE run_metrics SET '+name+'='+name+'+1 WHERE run_id=$1',[run]);
  await emit(run,name,fields,db);
}
