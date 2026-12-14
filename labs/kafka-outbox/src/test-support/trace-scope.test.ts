import { compactSnapshot } from './trace-scope';

const event = { runId:'test', ts:'now', type:'outbox_published', instanceId:'relay' };
const data = {
  db:{
    orders:[{ order_id:'a' }, { order_id:'b' }],
    outbox:[
      { event_id:'old', aggregate_id:'b', published_at:'earlier' },
      { event_id:'new', aggregate_id:'b', published_at:null },
    ],
    order_projection:[{ order_id:'a' }],
  },
  metrics:{ orders_written:2 },
};

it('scopes outbox by event, not aggregate, while counting the original snapshot', () => {
  const step = compactSnapshot(data, { ...event, orderId:'b', eventId:'new' });
  expect(step.db.orders).toEqual([{ order_id:'b' }]);
  expect(step.db.outbox).toEqual([{ event_id:'new', aggregate_id:'b', published_at:null }]);
  expect(step.dbCounts).toEqual({ orders:2, outbox:2, outboxPending:1 });
  expect(step.db.order_projection).toEqual([{ order_id:'a' }]);
  expect(step.metrics).toEqual(data.metrics);
  expect(data.db.outbox).toHaveLength(2);
});

it('does not borrow a row for a keyless event', () => {
  const step = compactSnapshot(data, { ...event, type:'partitions_assigned' });
  expect(step.db).toMatchObject({ orders:[], outbox:[] });
  expect(step.dbCounts.outboxPending).toBe(1);
});
