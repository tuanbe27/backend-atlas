import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { OrderEvent } from './events';
import { inc } from './metrics';
import { emit } from './trace';

export interface OrderRow {
  run_id: string; order_id: string; shop: string; status: string;
  total_cents: number; version: number; updated_at: Date;
}

// The caller owns the transaction. Use the row returned by INSERT/UPDATE,
// not a second read or a partial PATCH body, as the versioned snapshot.
export async function appendOrder(client: PoolClient, row: OrderRow, type: OrderEvent['type']) {
  const { run_id: runId, order_id: orderId, shop, status, version } = row;
  const event: OrderEvent = {
    eventId: randomUUID(), type, orderId, shop, version, occurredAt: row.updated_at.toISOString(),
    data: { status, totalCents: row.total_cents },
  };
  await client.query(
    'INSERT INTO outbox(run_id,event_id,aggregate_id,event_type,payload) VALUES($1,$2,$3,$4,$5)',
    [runId, event.eventId, orderId, type, event]);
  await inc(runId, 'orders_written', client);
  await emit(runId, 'order_written', { orderId, eventId: event.eventId, eventType: type, version }, client);
  return { orderId, version };
}
