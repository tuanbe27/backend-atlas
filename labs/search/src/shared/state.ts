import { Doc, es, metrics, names, pool } from './core';
import { aliases } from './catalog';
import { kafkaSnapshot } from './stream';

export async function state(id: string, productId?: string, replay = false) {
  const n = names(id);
  const current = await aliases(id);
  const indices = await es.indices.exists({ index: n.v2 }) ? [n.v1, n.v2] : [n.v1];
  const snapshots = await Promise.all(indices.map(async index => {
    const result = await es.search<Doc>({
      index, size: 20, version: true,
      query: productId ? { ids: { values: [productId] } } : { match_all: {} },
    });
    const active = await es.count({ index, query: { term: { status: 'active' } } });
    return {
      index, count: active.count,
      docs: result.hits.hits.map(d => ({ ...d._source, _version: d._version })),
    };
  }));
  const dlt = await pool.query('SELECT * FROM dlt_records WHERE run_id=$1', [id]);
  const kafka = await kafkaSnapshot(id, replay || current.read === n.v2);
  return { es: { aliases: current, indices: snapshots }, kafka, lag: kafka.lag,
    db: { dlt_records: dlt.rows }, metrics: await metrics(id) };
}
