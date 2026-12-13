export interface OrderEvent {
  eventId: string;
  type: 'order.created' | 'order.updated' | 'order.cancelled';
  orderId: string;
  shop: string;
  version: number;
  occurredAt: string;
  data: { status: string; totalCents: number };
}
export function headers(runId: string, event: OrderEvent) {
  return { 'event-id': event.eventId, 'event-type': event.type, 'run-id': runId };
}
