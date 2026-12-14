import type { TraceEvent } from '../shared/trace';
import type { snapshot } from '../shared/snapshot';

export const snapshotScope = 'Chỉ giữ orders có order_id = event.orderId và outbox có event_id = event.eventId. '
  + 'Thiếu khoá thì bảng tương ứng trống. dbCounts đếm toàn run trước khi lọc; outboxPending đếm dòng có published_at = null.';

// Preserve both the event-specific version in outbox and totals from the
// same DB read. A single order can have many outbox rows in this scenario.
export function compactSnapshot(data: Awaited<ReturnType<typeof snapshot>>, event: TraceEvent) {
  const { orders, outbox } = data.db;
  return {
    ...data,
    dbCounts: {
      orders: orders.length,
      outbox: outbox.length,
      outboxPending: outbox.filter((row: { published_at:string|null }) => row.published_at === null).length,
    },
    db: {
      ...data.db,
      orders: orders.filter((row: { order_id:string }) => row.order_id === event.orderId),
      outbox: outbox.filter((row: { event_id:string }) => row.event_id === event.eventId),
    },
  };
}
