import type { Message } from '@confluentinc/kafka-javascript';
import type { estypes } from '@elastic/elasticsearch';
import { offsets } from '../shared/stream';
import { Doc, emit, Envelope, es, limit, names, pool, producer, takeFault } from '../shared/core';

async function deadLetter(id: string, change: Envelope, partition: number, offset: number,
                          attempts: number, reason: string) {
  const ack = await producer.send({ topic: names(id).dlt, messages: [{
    key: change.productId, value: JSON.stringify({ change, partition, offset, attempts, reason }),
  }] });
  if (ack.length !== 1 || ack[0].errorCode) throw new Error('DLT not acknowledged');
  await pool.query('INSERT INTO dlt_records VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
    [id, change.eventId, partition, offset, attempts, reason]);
  await emit(id, 'dlt_written', { partition, offset, productId: change.productId, attempts, reason });
}

export async function bulk(id: string, index: string, records: Message[], replay: boolean) {
  const max = limit('MAX_ATTEMPTS', 3);
  const batch = records.map(({ partition, offset, value }) => {
    const change: Envelope = JSON.parse(value!.toString());
    return { change, partition, offset };
  });
  const fault = replay ? undefined : await takeFault(id, 'items', batch.map(b => b.change.productId));
  const [kind, target, count] = fault?.split(':') ?? [];
  let pending = batch;
  for (let attempt = 1; pending.length; attempt++) {
    const operations: (estypes.BulkOperationContainer | Doc)[] = [];
    for (const { change } of pending) {
      const { productId, version, shop, data } = change;
      const meta = { _index: index, _id: productId, version, version_type: 'external' as const };
      // Keep the tombstone indexed after the short physical delete GC window.
      const doc: Doc = { ...data, productId, version, shop };
      const corrupt = target === productId && (kind === 'poison' || attempt <= Number(count));
      operations.push({ index: meta }, { ...doc, ...(corrupt ? { rejectedByStrictMapping: true } : {}) });
    }
    const result = await es.bulk({ operations, refresh: true });
    if (result.items.length !== pending.length) throw new Error('Bulk response is incomplete');
    const retry: typeof batch = [];
    for (const [i, action] of result.items.entries()) {
      const item = action.index ?? action.delete!;
      const row = pending[i];
      const { change, partition, offset } = row;
      const { productId, version, type } = change;
      const trace = { productId, version, partition, offset, attempt, index };
      if (item.status === 409) {
        const current = await es.get<Doc>({ index, id: productId });
        await emit(id, current._version === version ? 'duplicate_skipped' : 'stale_skipped',
          { ...trace, currentVersion: current._version });
      } else if (item.error) {
        const reason = item.error.type ?? 'bulk_error';
        await emit(id, 'bulk_partial_failure', { ...trace, reason, size: pending.length });
        if (attempt === max) await deadLetter(id, change, partition, offset, attempt, reason);
        else retry.push(row);
      } else {
        await emit(id, type === 'product.deleted' ? 'product_deleted' : 'product_indexed', trace);
      }
    }
    pending = retry;
    if (pending.length) {
      const n = names(id);
      const active = await es.count({ index, query: { term: { status: 'active' } } });
      const positions = await offsets(n.topic, replay ? n.replay : n.group);
      await emit(id, 'indexer_retry', {
        index, size: pending.length, attempt: attempt + 1, active: active.count, lag: positions.lag,
      });
    }
  }
}
