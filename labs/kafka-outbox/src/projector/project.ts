import { tx } from '../shared/db';
import type { OrderEvent } from '../shared/events';
import { inc } from '../shared/metrics';
import { emit } from '../shared/trace';

export interface Delivery {
  partition: number;
  offset: number;
  eventId: string;
  eventType?: OrderEvent['type'];
  orderId?: string;
  version?: number;
}

export class VersionGap extends Error {
  constructor(readonly expectedVersion: number) { super('version_gap'); }
}

export async function project(runId: string, event: OrderEvent, delivery: Delivery) {
  const { eventId, orderId, version, shop, data } = event;
  await tx(async db => {
    const inbox = await db.query(
      "INSERT INTO processed_events(run_id,consumer,event_id) VALUES($1,'projector',$2) ON CONFLICT DO NOTHING",
      [runId, eventId]);
    if (!inbox.rowCount) {
      await inc(runId, 'duplicate_skipped', db);
      return emit(runId, 'duplicate_skipped', { ...delivery }, db);
    }

    const { rows: [previous] } = await db.query(
      'SELECT version,status,total_cents FROM order_projection WHERE run_id=$1 AND order_id=$2 FOR UPDATE',
      [runId, orderId]);
    const expected = (previous?.version ?? 0) + 1;
    if (version < expected) {
      await inc(runId, 'stale_skipped', db);
      return emit(runId, 'stale_skipped', { ...delivery, expectedVersion: expected }, db);
    }
    // Roll back the inbox too: a retry or redrive must be able to apply this event.
    if (version > expected) throw new VersionGap(expected);

    const values = [runId, orderId, shop, data.status, data.totalCents, version, eventId];
    await db.query(previous
      ? `UPDATE order_projection SET shop=$3,status=$4,total_cents=$5,version=$6,
           last_event_id=$7,applied_at=clock_timestamp() WHERE run_id=$1 AND order_id=$2`
      : `INSERT INTO order_projection(run_id,order_id,shop,status,total_cents,version,last_event_id)
           VALUES($1,$2,$3,$4,$5,$6,$7)`, values);

    // Keep the final cancelled version but remove its previous contribution.
    const wasActive = previous && previous.status !== 'cancelled';
    const active = data.status !== 'cancelled';
    const count = Number(active) - (wasActive ? 1 : 0);
    const cents = (active ? data.totalCents : 0) - (wasActive ? previous.total_cents : 0);
    await db.query(`INSERT INTO shop_totals(run_id,shop,order_count,total_cents) VALUES($1,$2,$3,$4)
      ON CONFLICT (run_id,shop) DO UPDATE SET order_count=shop_totals.order_count+EXCLUDED.order_count,
        total_cents=shop_totals.total_cents+EXCLUDED.total_cents`, [runId, shop, count, cents]);
    await inc(runId, 'projection_applied', db);
    await emit(runId, 'projection_applied', { ...delivery, totalCents: data.totalCents }, db);
  });
}
